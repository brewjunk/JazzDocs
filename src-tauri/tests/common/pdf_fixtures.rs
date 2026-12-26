#![allow(dead_code)]

use jazzdocs_lib::core::{CoreError, EmbedPdfResult, PdfDocumentInfo};
use lopdf::dictionary;
use std::fmt::Write as _;
use std::fs;
use std::path::Path;

const PDF_PADDING: [u8; 32] = [
    0x28, 0xBF, 0x4E, 0x5E, 0x4E, 0x75, 0x8A, 0x41,
    0x64, 0x00, 0x4E, 0x56, 0xFF, 0xFA, 0x01, 0x08,
    0x2E, 0x2E, 0x00, 0xB6, 0xD0, 0x68, 0x3E, 0x80,
    0x2F, 0x0C, 0xA9, 0xFE, 0x64, 0x53, 0x69, 0x7A,
];

fn escape_pdf_literal(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for ch in text.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '(' => out.push_str("\\("),
            ')' => out.push_str("\\)"),
            c if c.is_ascii() && !c.is_ascii_control() => out.push(c),
            _ => out.push(' '),
        }
    }
    out
}

fn hex_encode(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        let _ = write!(&mut out, "{b:02X}");
    }
    out
}

fn pad_password(password: &str) -> [u8; 32] {
    let mut padded = [0u8; 32];
    let bytes = password.as_bytes();
    let take = bytes.len().min(32);
    padded[..take].copy_from_slice(&bytes[..take]);
    if take < 32 {
        padded[take..].copy_from_slice(&PDF_PADDING[..(32 - take)]);
    }
    padded
}

fn rc4(key: &[u8], data: &[u8]) -> Vec<u8> {
    let mut s = [0u8; 256];
    for (i, slot) in s.iter_mut().enumerate() {
        *slot = i as u8;
    }
    let mut j: u8 = 0;
    for i in 0..256 {
        j = j.wrapping_add(s[i]).wrapping_add(key[i % key.len()]);
        s.swap(i, j as usize);
    }
    let mut i: u8 = 0;
    j = 0;
    let mut out = Vec::with_capacity(data.len());
    for &byte in data {
        i = i.wrapping_add(1);
        j = j.wrapping_add(s[i as usize]);
        s.swap(i as usize, j as usize);
        let k = s[s[i as usize].wrapping_add(s[j as usize]) as usize];
        out.push(byte ^ k);
    }
    out
}

/// Standard RFC 1321 MD5 implementation (for PDF 1.4 RC4-40 test fixture generation).
fn md5(message: &[u8]) -> [u8; 16] {
    const S: [u32; 64] = [
        7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
        5,  9, 14, 20, 5,  9, 14, 20, 5,  9, 14, 20, 5,  9, 14, 20,
        4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
        6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
    ];
    const K: [u32; 64] = [
        0xd76aa478, 0xe8c7b756, 0x242070db, 0xc1bdceee,
        0xf57c0faf, 0x4787c62a, 0xa8304613, 0xfd469501,
        0x698098d8, 0x8b44f7af, 0xffff5bb1, 0x895cd7be,
        0x6b901122, 0xfd987193, 0xa679438e, 0x49b40821,
        0xf61e2562, 0xc040b340, 0x265e5a51, 0xe9b6c7aa,
        0xd62f105d, 0x02441453, 0xd8a1e681, 0xe7d3fbc8,
        0x21e1cde6, 0xc33707d6, 0xf4d50d87, 0x455a14ed,
        0xa9e3e905, 0xfcefa3f8, 0x676f02d9, 0x8d2a4c8a,
        0xfffa3942, 0x8771f681, 0x6d9d6122, 0xfde5380c,
        0xa4beea44, 0x4bdecfa9, 0xf6bb4b60, 0xbebfbc70,
        0x289b7ec6, 0xeaa127fa, 0xd4ef3085, 0x04881d05,
        0xd9d4d039, 0xe6db99e5, 0x1fa27cf8, 0xc4ac5665,
        0xf4292244, 0x432aff97, 0xab9423a7, 0xfc93a039,
        0x655b59c3, 0x8f0ccc92, 0xffeff47d, 0x85845dd1,
        0x6fa87e4f, 0xfe2ce6e0, 0xa3014314, 0x4e0811a1,
        0xf7537e82, 0xbd3af235, 0x2ad7d2bb, 0xeb86d391,
    ];

    let mut data = message.to_vec();
    let bit_len = (message.len() as u64).wrapping_mul(8);
    data.push(0x80);
    while data.len() % 64 != 56 {
        data.push(0);
    }
    data.extend_from_slice(&bit_len.to_le_bytes());

    let mut a0: u32 = 0x67452301;
    let mut b0: u32 = 0xefcdab89;
    let mut c0: u32 = 0x98badcfe;
    let mut d0: u32 = 0x10325476;

    for chunk in data.chunks_exact(64) {
        let mut m = [0u32; 16];
        for (i, word) in m.iter_mut().enumerate() {
            let base = i * 4;
            *word = u32::from_le_bytes([
                chunk[base],
                chunk[base + 1],
                chunk[base + 2],
                chunk[base + 3],
            ]);
        }

        let (mut a, mut b, mut c, mut d) = (a0, b0, c0, d0);
        for i in 0..64 {
            let (f, g) = match i {
                0..=15 => ((b & c) | ((!b) & d), i),
                16..=31 => ((d & b) | ((!d) & c), (5 * i + 1) % 16),
                32..=47 => (b ^ c ^ d, (3 * i + 5) % 16),
                _ => (c ^ (b | (!d)), (7 * i) % 16),
            };
            let temp = d;
            d = c;
            c = b;
            let sum = a.wrapping_add(f).wrapping_add(K[i]).wrapping_add(m[g]);
            b = b.wrapping_add(sum.rotate_left(S[i]));
            a = temp;
        }
        a0 = a0.wrapping_add(a);
        b0 = b0.wrapping_add(b);
        c0 = c0.wrapping_add(c);
        d0 = d0.wrapping_add(d);
    }

    let mut out = [0u8; 16];
    out[0..4].copy_from_slice(&a0.to_le_bytes());
    out[4..8].copy_from_slice(&b0.to_le_bytes());
    out[8..12].copy_from_slice(&c0.to_le_bytes());
    out[12..16].copy_from_slice(&d0.to_le_bytes());
    out
}

fn encrypt_pdf_bytes(file_key: &[u8; 5], obj_num: u32, plaintext: &[u8]) -> Vec<u8> {
    let mut input = Vec::with_capacity(10);
    input.extend_from_slice(file_key);
    let num_bytes = obj_num.to_le_bytes();
    input.extend_from_slice(&num_bytes[..3]);
    input.extend_from_slice(&[0u8, 0u8]);
    let digest = md5(&input);
    rc4(&digest[..10], plaintext)
}

pub struct PageSpec {
    pub width_pt: f32,
    pub height_pt: f32,
    pub lines: Vec<String>,
}

impl PageSpec {
    pub fn letter(lines: Vec<String>) -> Self {
        Self {
            width_pt: 612.0,
            height_pt: 792.0,
            lines,
        }
    }
}

pub struct OutlineSpec {
    pub title: String,
    pub page_index: usize,
    pub y_pt: Option<f32>,
    pub children: Vec<OutlineSpec>,
}

/// Writes a valid PDF 1.4 file with Helvetica text streams and optional RC4-40 user password.
pub fn write_test_pdf(path: &Path, pages: &[PageSpec], user_password: Option<&str>) {
    write_test_pdf_with_outlines(path, pages, &[], user_password);
}

fn count_outline_nodes(nodes: &[OutlineSpec]) -> usize {
    nodes
        .iter()
        .map(|n| 1 + count_outline_nodes(&n.children))
        .sum()
}

/// Writes a valid PDF 1.4 file with optional standard PDF `/Outlines` tree and optional RC4-40 user password.
pub fn write_test_pdf_with_outlines(
    path: &Path,
    pages: &[PageSpec],
    outlines: &[OutlineSpec],
    user_password: Option<&str>,
) {
    assert!(!pages.is_empty(), "PDF must have at least one page");

    let doc_id: [u8; 16] = *b"JAZZDOCS_TEST_ID";
    let permissions: i32 = -4;

    let encryption = user_password.map(|pwd| {
        let padded_user = pad_password(pwd);
        let owner_hash = md5(&padded_user);
        let o_val = rc4(&owner_hash[..5], &padded_user);

        let mut key_input = Vec::with_capacity(32 + 32 + 4 + 16);
        key_input.extend_from_slice(&padded_user);
        key_input.extend_from_slice(&o_val);
        key_input.extend_from_slice(&permissions.to_le_bytes());
        key_input.extend_from_slice(&doc_id);
        let key_digest = md5(&key_input);
        let mut file_key = [0u8; 5];
        file_key.copy_from_slice(&key_digest[..5]);

        let u_val = rc4(&file_key, &PDF_PADDING);
        (file_key, o_val, u_val)
    });

    // Object numbering:
    // 1: Catalog
    // 2: Pages
    // 3: Font (Helvetica)
    // For page i (0..N):
    //   page_obj    = 4 + 2*i
    //   content_obj = 5 + 2*i
    // Optional encrypt_obj = 4 + 2*N
    // Optional outlines root + Bookmark objects follow after encrypt_obj
    let page_count = pages.len();
    let encrypt_obj_num = encryption.as_ref().map(|_| 4 + 2 * page_count);
    let next_obj_after_encrypt = 4 + 2 * page_count + usize::from(encrypt_obj_num.is_some());
    let outlines_root_num = if outlines.is_empty() {
        None
    } else {
        Some(next_obj_after_encrypt)
    };
    let outline_node_count = count_outline_nodes(outlines);
    let total_objects =
        next_obj_after_encrypt - 1 + if outlines.is_empty() { 0 } else { 1 + outline_node_count };

    let mut pdf = Vec::<u8>::new();
    pdf.extend_from_slice(b"%PDF-1.4\n%\xE2\xE3\xCF\xD3\n");

    let mut offsets: Vec<usize> = Vec::with_capacity(total_objects + 1);
    offsets.push(0); // obj 0 (free)

    // Obj 1: Catalog
    offsets.push(pdf.len());
    if let Some(root_num) = outlines_root_num {
        pdf.extend_from_slice(
            format!("1 0 obj\n<< /Type /Catalog /Pages 2 0 R /Outlines {root_num} 0 R >>\nendobj\n")
                .as_bytes(),
        );
    } else {
        pdf.extend_from_slice(b"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");
    }

    // Obj 2: Pages
    offsets.push(pdf.len());
    let mut kids = String::new();
    for i in 0..page_count {
        let _ = write!(&mut kids, "{} 0 R ", 4 + 2 * i);
    }
    pdf.extend_from_slice(
        format!("2 0 obj\n<< /Type /Pages /Kids [ {kids}] /Count {page_count} >>\nendobj\n")
            .as_bytes(),
    );

    // Obj 3: Font
    offsets.push(pdf.len());
    pdf.extend_from_slice(
        b"3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
    );

    // Pages + Content Streams
    for (i, spec) in pages.iter().enumerate() {
        let page_obj = 4 + 2 * i;
        let content_obj = 5 + 2 * i;

        offsets.push(pdf.len());
        pdf.extend_from_slice(
            format!(
                "{page_obj} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {} {}] /Resources << /Font << /F1 3 0 R >> >> /Contents {content_obj} 0 R >>\nendobj\n",
                spec.width_pt, spec.height_pt
            )
            .as_bytes(),
        );

        let mut stream = String::new();
        // Draw a visible dark header accent bar on the page so rendered pixels are unmistakably non-white
        let _ = writeln!(
            &mut stream,
            "q 0.15 0.25 0.55 rg 72 {} 180 14 re f Q",
            spec.height_pt - 56.0
        );
        stream.push_str("BT\n0 0 0 rg\n/F1 18 Tf\n");
        for (line_idx, line) in spec.lines.iter().enumerate() {
            let y = spec.height_pt - 100.0 - (line_idx as f32) * 26.0;
            let escaped = escape_pdf_literal(line);
            let _ = writeln!(&mut stream, "1 0 0 1 72 {y} Tm ({escaped}) Tj");
        }
        stream.push_str("ET\n");

        let stream_bytes = match &encryption {
            Some((file_key, _, _)) => {
                encrypt_pdf_bytes(file_key, content_obj as u32, stream.as_bytes())
            }
            None => stream.into_bytes(),
        };

        offsets.push(pdf.len());
        pdf.extend_from_slice(
            format!("{content_obj} 0 obj\n<< /Length {} >>\nstream\n", stream_bytes.len())
                .as_bytes(),
        );
        pdf.extend_from_slice(&stream_bytes);
        pdf.extend_from_slice(b"\nendstream\nendobj\n");
    }

    if let (Some(enc_num), Some((_, o_val, u_val))) = (encrypt_obj_num, &encryption) {
        offsets.push(pdf.len());
        pdf.extend_from_slice(
            format!(
                "{enc_num} 0 obj\n<< /Filter /Standard /V 1 /R 2 /O <{}> /U <{}> /P {permissions} >>\nendobj\n",
                hex_encode(o_val),
                hex_encode(u_val)
            )
            .as_bytes(),
        );
    }

    if let Some(root_num) = outlines_root_num {
        struct FlatOutline<'a> {
            obj_num: usize,
            parent_num: usize,
            prev_num: Option<usize>,
            next_num: Option<usize>,
            first_child: Option<usize>,
            last_child: Option<usize>,
            visible_descendants: usize,
            spec: &'a OutlineSpec,
        }

        fn assign_ids<'a>(
            nodes: &'a [OutlineSpec],
            parent_num: usize,
            next_id: &mut usize,
            out: &mut Vec<FlatOutline<'a>>,
        ) -> (Option<usize>, Option<usize>, usize) {
            if nodes.is_empty() {
                return (None, None, 0);
            }
            let mut sibling_indices: Vec<usize> = Vec::with_capacity(nodes.len());
            let mut total_visible = 0;

            for spec in nodes {
                let obj_num = *next_id;
                *next_id += 1;
                let idx = out.len();
                out.push(FlatOutline {
                    obj_num,
                    parent_num,
                    prev_num: None,
                    next_num: None,
                    first_child: None,
                    last_child: None,
                    visible_descendants: 0,
                    spec,
                });
                sibling_indices.push(idx);
                let (fc, lc, desc_count) = assign_ids(&spec.children, obj_num, next_id, out);
                out[idx].first_child = fc;
                out[idx].last_child = lc;
                out[idx].visible_descendants = desc_count;
                total_visible += 1 + desc_count;
            }

            for pos in 0..sibling_indices.len() {
                let cur = sibling_indices[pos];
                if pos > 0 {
                    out[cur].prev_num = Some(out[sibling_indices[pos - 1]].obj_num);
                }
                if pos + 1 < sibling_indices.len() {
                    out[cur].next_num = Some(out[sibling_indices[pos + 1]].obj_num);
                }
            }

            let first = Some(out[sibling_indices[0]].obj_num);
            let last = Some(out[*sibling_indices.last().unwrap()].obj_num);
            (first, last, total_visible)
        }

        let mut next_id = root_num + 1;
        let mut flat = Vec::with_capacity(outline_node_count);
        let (first_root, last_root, total_visible) =
            assign_ids(outlines, root_num, &mut next_id, &mut flat);

        // Outlines root dict
        offsets.push(pdf.len());
        pdf.extend_from_slice(
            format!(
                "{root_num} 0 obj\n<< /Type /Outlines /First {} 0 R /Last {} 0 R /Count {total_visible} >>\nendobj\n",
                first_root.unwrap(),
                last_root.unwrap()
            )
            .as_bytes(),
        );

        // Bookmark entry dicts
        for item in flat {
            offsets.push(pdf.len());
            let page_obj = 4 + 2 * item.spec.page_index;
            let y_token = match item.spec.y_pt {
                Some(y) => format!("{y:.2}"),
                None => "null".to_string(),
            };
            let title_escaped = escape_pdf_literal(&item.spec.title);
            let mut dict = format!(
                "<< /Title ({title_escaped}) /Parent {} 0 R /Dest [{page_obj} 0 R /XYZ null {y_token} null]",
                item.parent_num
            );
            if let Some(prev) = item.prev_num {
                let _ = write!(&mut dict, " /Prev {prev} 0 R");
            }
            if let Some(next) = item.next_num {
                let _ = write!(&mut dict, " /Next {next} 0 R");
            }
            if let (Some(fc), Some(lc)) = (item.first_child, item.last_child) {
                let _ = write!(
                    &mut dict,
                    " /First {fc} 0 R /Last {lc} 0 R /Count {}",
                    item.visible_descendants
                );
            }
            dict.push_str(" >>");
            pdf.extend_from_slice(format!("{} 0 obj\n{dict}\nendobj\n", item.obj_num).as_bytes());
        }
    }

    let xref_offset = pdf.len();
    pdf.extend_from_slice(format!("xref\n0 {}\n", total_objects + 1).as_bytes());
    pdf.extend_from_slice(b"0000000000 65535 f \n");
    for offset in &offsets[1..] {
        pdf.extend_from_slice(format!("{offset:010} 00000 n \n").as_bytes());
    }

    let id_hex = hex_encode(&doc_id);
    if let Some(enc_num) = encrypt_obj_num {
        pdf.extend_from_slice(
            format!(
                "trailer\n<< /Size {} /Root 1 0 R /Encrypt {enc_num} 0 R /ID [<{id_hex}> <{id_hex}>] >>\nstartxref\n{xref_offset}\n%%EOF\n",
                total_objects + 1
            )
            .as_bytes(),
        );
    } else {
        pdf.extend_from_slice(
            format!(
                "trailer\n<< /Size {} /Root 1 0 R /ID [<{id_hex}> <{id_hex}>] >>\nstartxref\n{xref_offset}\n%%EOF\n",
                total_objects + 1
            )
            .as_bytes(),
        );
    }

    fs::write(path, pdf).expect("write test PDF fixture");
}

/// Writes a single-page PDF 1.4 containing one standard Helvetica text block and one
/// subsetted font (`/BaseFont /ABCDEF+TimesNewRomanPS-BoldMT`) text block.
pub fn write_test_pdf_with_subset_font(
    path: &Path,
    standard_line: &str,
    subset_line: &str,
) {
    let mut doc = lopdf::Document::with_version("1.4");
    let pages_id = doc.new_object_id();

    let helv_id = doc.add_object(dictionary! {
        "Type" => "Font",
        "Subtype" => "Type1",
        "BaseFont" => "Helvetica",
    });

    let subset_font_id = doc.add_object(dictionary! {
        "Type" => "Font",
        "Subtype" => "Type1",
        "BaseFont" => "ABCDEF+TimesNewRomanPS-BoldMT",
    });

    let content_str = format!(
        "BT\n0 0 0 rg\n/F1 16 Tf\n1 0 0 1 72 700 Tm ({}) Tj\nET\nBT\n0.1 0.2 0.4 rg\n/F2 14 Tf\n1 0 0 1 72 640 Tm ({}) Tj\nET\n",
        escape_pdf_literal(standard_line),
        escape_pdf_literal(subset_line),
    );
    let content_id = doc.add_object(lopdf::Stream::new(
        dictionary! {},
        content_str.into_bytes(),
    ));

    let resources = dictionary! {
        "Font" => dictionary! {
            "F1" => helv_id,
            "F2" => subset_font_id,
        },
    };

    let page_id = doc.add_object(dictionary! {
        "Type" => "Page",
        "Parent" => pages_id,
        "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
        "Resources" => resources,
        "Contents" => content_id,
    });

    doc.objects.insert(
        pages_id,
        lopdf::Object::Dictionary(dictionary! {
            "Type" => "Pages",
            "Kids" => vec![page_id.into()],
            "Count" => 1,
        }),
    );

    let catalog_id = doc.add_object(dictionary! {
        "Type" => "Catalog",
        "Pages" => pages_id,
    });
    doc.trailer.set("Root", catalog_id);
    doc.save(path).expect("save subset font PDF fixture");
}

/// Writes a single-page PDF 1.4 with interactive AcroForm fields:
/// - Text field `full_name` (initial value `"Initial Name"`)
/// - Checkbox `agree_terms` (unchecked)
/// - Radio group `plan_tier` with two options `Basic` (selected) and `Pro` (unselected)
/// - ComboBox `country` with options `["USA", "Canada", "Japan"]` (selected `"USA"`)
pub fn write_test_pdf_with_acroform(path: &Path) {
    let mut doc = lopdf::Document::with_version("1.4");
    let pages_id = doc.new_object_id();

    let helv_id = doc.add_object(dictionary! {
        "Type" => "Font",
        "Subtype" => "Type1",
        "BaseFont" => "Helvetica",
    });

    let content_id = doc.add_object(lopdf::Stream::new(
        dictionary! {},
        b"BT /F1 14 Tf 72 740 Td (JazzDocs Registration Form) Tj ET\n".to_vec(),
    ));

    let page_id = doc.new_object_id();

    // Helper empty appearance stream
    let make_ap_stream = |doc: &mut lopdf::Document, draw: &[u8]| -> lopdf::ObjectId {
        doc.add_object(lopdf::Stream::new(
            dictionary! {
                "Type" => "XObject",
                "Subtype" => "Form",
                "BBox" => vec![0.into(), 0.into(), 18.into(), 18.into()],
            },
            draw.to_vec(),
        ))
    };

    // 1. Text field: full_name
    let text_field_id = doc.add_object(dictionary! {
        "Type" => "Annot",
        "Subtype" => "Widget",
        "FT" => "Tx",
        "T" => lopdf::Object::String(b"full_name".to_vec(), lopdf::StringFormat::Literal),
        "V" => lopdf::Object::String(b"Initial Name".to_vec(), lopdf::StringFormat::Literal),
        "Rect" => vec![72.into(), 660.into(), 300.into(), 686.into()],
        "DA" => lopdf::Object::String(b"/Helv 12 Tf 0 0 0 rg".to_vec(), lopdf::StringFormat::Literal),
        "F" => 4,
        "P" => page_id,
    });

    // 2. Checkbox: agree_terms
    let cb_yes_ap = make_ap_stream(&mut doc, b"0 0 0 RG 2 2 14 14 re S 4 9 m 8 4 l 14 14 l S");
    let cb_off_ap = make_ap_stream(&mut doc, b"0 0 0 RG 2 2 14 14 re S");
    let checkbox_field_id = doc.add_object(dictionary! {
        "Type" => "Annot",
        "Subtype" => "Widget",
        "FT" => "Btn",
        "T" => lopdf::Object::String(b"agree_terms".to_vec(), lopdf::StringFormat::Literal),
        "V" => "Off",
        "AS" => "Off",
        "Rect" => vec![72.into(), 610.into(), 90.into(), 628.into()],
        "AP" => dictionary! {
            "N" => dictionary! {
                "Yes" => cb_yes_ap,
                "Off" => cb_off_ap,
            },
        },
        "F" => 4,
        "P" => page_id,
    });

    // 3. Radio group: plan_tier (Basic / Pro)
    let radio_parent_id = doc.new_object_id();
    let radio_basic_on = make_ap_stream(&mut doc, b"0 0 0 rg 4 4 10 10 re f");
    let radio_basic_off = make_ap_stream(&mut doc, b"0 0 0 RG 2 2 14 14 re S");
    let radio_pro_on = make_ap_stream(&mut doc, b"0 0 0 rg 4 4 10 10 re f");
    let radio_pro_off = make_ap_stream(&mut doc, b"0 0 0 RG 2 2 14 14 re S");

    let radio_basic_id = doc.add_object(dictionary! {
        "Type" => "Annot",
        "Subtype" => "Widget",
        "Parent" => radio_parent_id,
        "AS" => "Basic",
        "Rect" => vec![72.into(), 560.into(), 90.into(), 578.into()],
        "AP" => dictionary! {
            "N" => dictionary! {
                "Basic" => radio_basic_on,
                "Off" => radio_basic_off,
            },
        },
        "F" => 4,
        "P" => page_id,
    });

    let radio_pro_id = doc.add_object(dictionary! {
        "Type" => "Annot",
        "Subtype" => "Widget",
        "Parent" => radio_parent_id,
        "AS" => "Off",
        "Rect" => vec![140.into(), 560.into(), 158.into(), 578.into()],
        "AP" => dictionary! {
            "N" => dictionary! {
                "Pro" => radio_pro_on,
                "Off" => radio_pro_off,
            },
        },
        "F" => 4,
        "P" => page_id,
    });

    // Bit 16 (32768) = Radio, Bit 15 (16384) = NoToggleToOff
    doc.objects.insert(
        radio_parent_id,
        lopdf::Object::Dictionary(dictionary! {
            "FT" => "Btn",
            "Ff" => 49152,
            "T" => lopdf::Object::String(b"plan_tier".to_vec(), lopdf::StringFormat::Literal),
            "V" => "Basic",
            "Kids" => vec![radio_basic_id.into(), radio_pro_id.into()],
        }),
    );

    // 4. ComboBox (dropdown): country
    // Bit 18 (131072) = Combo
    let select_field_id = doc.add_object(dictionary! {
        "Type" => "Annot",
        "Subtype" => "Widget",
        "FT" => "Ch",
        "Ff" => 131072,
        "T" => lopdf::Object::String(b"country".to_vec(), lopdf::StringFormat::Literal),
        "Opt" => vec![
            lopdf::Object::String(b"USA".to_vec(), lopdf::StringFormat::Literal),
            lopdf::Object::String(b"Canada".to_vec(), lopdf::StringFormat::Literal),
            lopdf::Object::String(b"Japan".to_vec(), lopdf::StringFormat::Literal),
        ],
        "V" => lopdf::Object::String(b"USA".to_vec(), lopdf::StringFormat::Literal),
        "I" => vec![0.into()],
        "Rect" => vec![72.into(), 500.into(), 260.into(), 526.into()],
        "DA" => lopdf::Object::String(b"/Helv 12 Tf 0 0 0 rg".to_vec(), lopdf::StringFormat::Literal),
        "F" => 4,
        "P" => page_id,
    });

    doc.objects.insert(
        page_id,
        lopdf::Object::Dictionary(dictionary! {
            "Type" => "Page",
            "Parent" => pages_id,
            "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
            "Resources" => dictionary! {
                "Font" => dictionary! {
                    "F1" => helv_id,
                },
            },
            "Contents" => content_id,
            "Annots" => vec![
                text_field_id.into(),
                checkbox_field_id.into(),
                radio_basic_id.into(),
                radio_pro_id.into(),
                select_field_id.into(),
            ],
        }),
    );

    doc.objects.insert(
        pages_id,
        lopdf::Object::Dictionary(dictionary! {
            "Type" => "Pages",
            "Kids" => vec![page_id.into()],
            "Count" => 1,
        }),
    );

    let acroform_id = doc.add_object(dictionary! {
        "Fields" => vec![
            text_field_id.into(),
            checkbox_field_id.into(),
            radio_parent_id.into(),
            select_field_id.into(),
        ],
        "NeedAppearances" => true,
        "DR" => dictionary! {
            "Font" => dictionary! {
                "Helv" => helv_id,
            },
        },
    });

    let catalog_id = doc.add_object(dictionary! {
        "Type" => "Catalog",
        "Pages" => pages_id,
        "AcroForm" => acroform_id,
    });
    doc.trailer.set("Root", catalog_id);
    doc.save(path).expect("save AcroForm PDF fixture");
}

/// Writes a single-page PDF 1.4 whose text lives inside a translated Form XObject (`/Subtype /Form`),
/// matching PDFs produced by Chrome, LaTeX, Word, and vector design tools.
pub fn write_test_pdf_with_form_xobject_text(path: &Path, form_line: &str) {
    let mut doc = lopdf::Document::with_version("1.4");
    let pages_id = doc.new_object_id();

    let helv_id = doc.add_object(dictionary! {
        "Type" => "Font",
        "Subtype" => "Type1",
        "BaseFont" => "Helvetica",
    });

    let form_stream = format!(
        "BT\n0 0 0 rg\n/F1 16 Tf\n1 0 0 1 10 20 Tm ({}) Tj\nET\n",
        escape_pdf_literal(form_line),
    );
    let form_xobj_id = doc.add_object(lopdf::Stream::new(
        dictionary! {
            "Type" => "XObject",
            "Subtype" => "Form",
            "BBox" => vec![0.into(), 0.into(), 400.into(), 80.into()],
            "Resources" => dictionary! {
                "Font" => dictionary! {
                    "F1" => helv_id,
                },
            },
        },
        form_stream.into_bytes(),
    ));

    // Place the Form XObject translated to (72, 660) on the page
    let page_stream = b"q 1 0 0 1 72 660 cm /Fm1 Do Q\n".to_vec();
    let content_id = doc.add_object(lopdf::Stream::new(dictionary! {}, page_stream));

    let page_id = doc.add_object(dictionary! {
        "Type" => "Page",
        "Parent" => pages_id,
        "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
        "Resources" => dictionary! {
            "XObject" => dictionary! {
                "Fm1" => form_xobj_id,
            },
        },
        "Contents" => content_id,
    });

    doc.objects.insert(
        pages_id,
        lopdf::Object::Dictionary(dictionary! {
            "Type" => "Pages",
            "Kids" => vec![page_id.into()],
            "Count" => 1,
        }),
    );

    let catalog_id = doc.add_object(dictionary! {
        "Type" => "Catalog",
        "Pages" => pages_id,
    });
    doc.trailer.set("Root", catalog_id);
    doc.save(path).expect("save Form XObject PDF fixture");
}

fn literal(text: &str) -> lopdf::Object {
    lopdf::Object::String(text.as_bytes().to_vec(), lopdf::StringFormat::Literal)
}

fn rect(left: i64, bottom: i64, right: i64, top: i64) -> lopdf::Object {
    lopdf::Object::Array(vec![left.into(), bottom.into(), right.into(), top.into()])
}

fn appearance(doc: &mut lopdf::Document, draw: &str) -> lopdf::ObjectId {
    doc.add_object(lopdf::Stream::new(
        dictionary! {
            "Type" => "XObject",
            "Subtype" => "Form",
            "BBox" => rect(0, 0, 18, 18),
        },
        draw.as_bytes().to_vec(),
    ))
}

/// Writes a three-page PDF as other programs produce it, for tests of what a save keeps.
///
/// - Page 1 has the field group `applicant` with `name` (`Ada`), `city` (`Paris`), the
///   checkbox `consent` (off, on-state `On`) and the dropdown `country` (`US`, shown as
///   `United States`), plus the first box of `initials` (`AL`).
/// - Page 2 has a Highlight by `Grace Reviewer` with a pop-up window, a reply to it by
///   `Alan Author`, a Note by `Grace Reviewer` without a name, a link to page 3 and the
///   text field `remarks` (`None yet`).
/// - Page 3 has the second box of `initials`.
/// - The outline has a red web link and a closed chapter with one entry.
pub fn write_test_reviewed_form_pdf(path: &Path) {
    let mut doc = lopdf::Document::with_version("1.7");
    let pages_id = doc.new_object_id();
    let page_ids = [doc.new_object_id(), doc.new_object_id(), doc.new_object_id()];
    let helv_id = doc.add_object(dictionary! {
        "Type" => "Font",
        "Subtype" => "Type1",
        "BaseFont" => "Helvetica",
    });
    let da = || literal("/Helv 12 Tf 0 0 0 rg");

    let group_id = doc.new_object_id();
    let name_ap = appearance(&mut doc, "BT (Ada) Tj ET");
    let name_id = doc.add_object(dictionary! {
        "Type" => "Annot", "Subtype" => "Widget", "FT" => "Tx", "Parent" => group_id,
        "T" => literal("name"), "V" => literal("Ada"), "DA" => da(),
        "Rect" => rect(72, 660, 300, 686), "F" => 4, "P" => page_ids[0],
        "AP" => dictionary! { "N" => name_ap },
    });
    let city_ap = appearance(&mut doc, "BT (Paris) Tj ET");
    let city_id = doc.add_object(dictionary! {
        "Type" => "Annot", "Subtype" => "Widget", "FT" => "Tx", "Parent" => group_id,
        "T" => literal("city"), "V" => literal("Paris"), "DA" => da(),
        "Rect" => rect(72, 620, 300, 646), "F" => 4, "P" => page_ids[0],
        "AP" => dictionary! { "N" => city_ap },
    });
    let consent_on = appearance(&mut doc, "4 9 m 8 4 l 14 14 l S");
    let consent_off = appearance(&mut doc, "2 2 14 14 re S");
    let consent_id = doc.add_object(dictionary! {
        "Type" => "Annot", "Subtype" => "Widget", "FT" => "Btn", "Parent" => group_id,
        "T" => literal("consent"), "V" => "Off", "AS" => "Off",
        "Rect" => rect(72, 580, 90, 598), "F" => 4, "P" => page_ids[0],
        "AP" => dictionary! { "N" => dictionary! { "Off" => consent_off, "On" => consent_on } },
    });
    let country_id = doc.add_object(dictionary! {
        "Type" => "Annot", "Subtype" => "Widget", "FT" => "Ch", "Ff" => 131072,
        "Parent" => group_id, "T" => literal("country"), "V" => literal("US"), "DA" => da(),
        "Opt" => vec![
            lopdf::Object::Array(vec![literal("US"), literal("United States")]),
            lopdf::Object::Array(vec![literal("JP"), literal("Japan")]),
        ],
        "Rect" => rect(72, 540, 260, 566), "F" => 4, "P" => page_ids[0],
    });
    doc.set_object(
        group_id,
        dictionary! {
            "T" => literal("applicant"),
            "Kids" => vec![name_id.into(), city_id.into(), consent_id.into(), country_id.into()],
        },
    );

    let initials_id = doc.new_object_id();
    let mut initials_box = |page_id: lopdf::ObjectId| {
        let ap = appearance(&mut doc, "BT (AL) Tj ET");
        doc.add_object(dictionary! {
            "Type" => "Annot", "Subtype" => "Widget", "Parent" => initials_id,
            "Rect" => rect(400, 60, 480, 86), "F" => 4, "P" => page_id,
            "AP" => dictionary! { "N" => ap },
        })
    };
    let initials_first = initials_box(page_ids[0]);
    let initials_last = initials_box(page_ids[2]);
    doc.set_object(
        initials_id,
        dictionary! {
            "FT" => "Tx", "T" => literal("initials"), "V" => literal("AL"), "DA" => da(),
            "Kids" => vec![initials_first.into(), initials_last.into()],
        },
    );

    let remarks_id = doc.add_object(dictionary! {
        "Type" => "Annot", "Subtype" => "Widget", "FT" => "Tx",
        "T" => literal("remarks"), "V" => literal("None yet"), "DA" => da(),
        "Rect" => rect(72, 60, 300, 86), "F" => 4, "P" => page_ids[1],
    });

    let highlight_ap = appearance(&mut doc, "1 0.9 0 rg 0 0 18 18 re f");
    let popup_id = doc.new_object_id();
    let highlight_id = doc.add_object(dictionary! {
        "Type" => "Annot", "Subtype" => "Highlight",
        "Rect" => rect(72, 686, 260, 706),
        "QuadPoints" => vec![
            72.into(), 706.into(), 260.into(), 706.into(),
            72.into(), 686.into(), 260.into(), 686.into(),
        ],
        "C" => vec![1.into(), 0.9.into(), 0.into()], "CA" => 0.5, "F" => 4,
        "NM" => literal("grace-1"), "T" => literal("Grace Reviewer"),
        "Subj" => literal("Highlight"), "Contents" => literal("Please check this figure"),
        "CreationDate" => literal("D:20240102030405Z"), "M" => literal("D:20240203040506Z"),
        "Popup" => popup_id, "P" => page_ids[1],
        "AP" => dictionary! { "N" => highlight_ap },
    });
    doc.set_object(
        popup_id,
        dictionary! {
            "Type" => "Annot", "Subtype" => "Popup", "Parent" => highlight_id,
            "Rect" => rect(400, 600, 560, 700), "Open" => false,
        },
    );
    let reply_id = doc.add_object(dictionary! {
        "Type" => "Annot", "Subtype" => "Text", "Rect" => rect(72, 700, 92, 720), "F" => 4,
        "NM" => literal("alan-1"), "T" => literal("Alan Author"),
        "Contents" => literal("Fixed in the next draft"), "IRT" => highlight_id, "RT" => "R",
        "M" => literal("D:20240304050607Z"), "P" => page_ids[1],
    });
    let unnamed_ap = appearance(&mut doc, "0 0.5 1 rg 0 0 18 18 re f");
    let unnamed_id = doc.add_object(dictionary! {
        "Type" => "Annot", "Subtype" => "Text", "Rect" => rect(300, 500, 320, 520), "F" => 28,
        "T" => literal("Grace Reviewer"), "Contents" => literal("Cite the source"),
        "M" => literal("D:20240405060708Z"), "Name" => "Help", "P" => page_ids[1],
        "AP" => dictionary! { "N" => unnamed_ap },
    });
    let link_id = doc.add_object(dictionary! {
        "Type" => "Annot", "Subtype" => "Link", "Rect" => rect(72, 400, 200, 420),
        "Dest" => vec![page_ids[2].into(), "Fit".into()],
    });

    let annots: [Vec<lopdf::Object>; 3] = [
        vec![
            name_id.into(), city_id.into(), consent_id.into(), country_id.into(),
            initials_first.into(),
        ],
        vec![
            link_id.into(), highlight_id.into(), popup_id.into(), reply_id.into(),
            unnamed_id.into(), remarks_id.into(),
        ],
        vec![initials_last.into()],
    ];
    for ((page_id, annots), text) in page_ids.iter().zip(annots).zip(["First", "Second", "Third"]) {
        let content_id = doc.add_object(lopdf::Stream::new(
            dictionary! {},
            format!("BT /F1 18 Tf 1 0 0 1 72 690 Tm ({text} page of the form) Tj ET\n").into_bytes(),
        ));
        doc.set_object(
            *page_id,
            dictionary! {
                "Type" => "Page", "Parent" => pages_id, "Contents" => content_id, "Annots" => annots,
            },
        );
    }
    // The pages inherit their size and fonts, which is legal and common.
    doc.set_object(
        pages_id,
        dictionary! {
            "Type" => "Pages", "Count" => 3,
            "Kids" => page_ids.iter().map(|id| (*id).into()).collect::<Vec<lopdf::Object>>(),
            "MediaBox" => rect(0, 0, 612, 792),
            "Resources" => dictionary! { "Font" => dictionary! { "F1" => helv_id } },
        },
    );

    let acroform_id = doc.add_object(dictionary! {
        "Fields" => vec![group_id.into(), initials_id.into(), remarks_id.into()],
        "DR" => dictionary! { "Font" => dictionary! { "Helv" => helv_id } },
    });

    let outlines_id = doc.new_object_id();
    let web_id = doc.new_object_id();
    let chapter_id = doc.new_object_id();
    let section_id = doc.add_object(dictionary! {
        "Title" => literal("Section"), "Parent" => chapter_id,
        "Dest" => vec![page_ids[2].into(), "Fit".into()],
    });
    doc.set_object(
        web_id,
        dictionary! {
            "Title" => literal("Publisher"), "Parent" => outlines_id, "Next" => chapter_id,
            "C" => vec![1.into(), 0.into(), 0.into()], "F" => 2,
            "A" => dictionary! { "S" => "URI", "URI" => literal("https://example.com/") },
        },
    );
    doc.set_object(
        chapter_id,
        dictionary! {
            "Title" => literal("Chapter"), "Parent" => outlines_id, "Prev" => web_id,
            "First" => section_id, "Last" => section_id, "Count" => -1,
            "Dest" => vec![page_ids[1].into(), "XYZ".into(), 72.into(), 700.into(), 2.into()],
        },
    );
    doc.set_object(
        outlines_id,
        dictionary! {
            "Type" => "Outlines", "First" => web_id, "Last" => chapter_id, "Count" => 2,
        },
    );

    let catalog_id = doc.add_object(dictionary! {
        "Type" => "Catalog", "Pages" => pages_id, "AcroForm" => acroform_id,
        "Outlines" => outlines_id, "Lang" => literal("en-GB"),
    });
    let info_id = doc.add_object(dictionary! {
        "Title" => literal("Application form"), "Author" => literal("Grace Reviewer"),
    });
    doc.trailer.set("Root", catalog_id);
    doc.trailer.set("Info", info_id);
    doc.save(path).expect("save reviewed form PDF fixture");
}

pub trait ExpectEmbedded {
    fn expect_embedded(self, message: &str) -> PdfDocumentInfo;
}

impl ExpectEmbedded for Result<EmbedPdfResult, CoreError> {
    fn expect_embedded(self, message: &str) -> PdfDocumentInfo {
        match self.expect(message) {
            EmbedPdfResult::Embedded { document } => document,
            EmbedPdfResult::Conflict => panic!("{message}: the PDF Document changed on disk"),
        }
    }
}
