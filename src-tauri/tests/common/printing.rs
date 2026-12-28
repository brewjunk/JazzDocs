//! A printer that keeps what it was asked to print.
#![allow(dead_code)]

use image::RgbaImage;
use jazzdocs_lib::core::CoreError;
use jazzdocs_lib::desktop::{DesktopAdapter, PrintOutcome};
use jazzdocs_lib::pdf::PrintJob;
use std::path::Path;
use std::sync::Mutex;

pub struct Printout {
    pub title: String,
    pub pages: Vec<RgbaImage>,
}

#[derive(Default)]
pub struct RecordingPrinter {
    printouts: Mutex<Vec<Printout>>,
    /// Runs while the print job is open, like the time the print dialog is on screen.
    pub while_printing: Mutex<Option<Box<dyn FnOnce() + Send>>>,
}

impl RecordingPrinter {
    pub fn take(&self) -> Vec<Printout> {
        std::mem::take(&mut self.printouts.lock().unwrap())
    }
}

pub fn print_page(job: &PrintJob, page_index: usize) -> RgbaImage {
    let page = job.render_page(page_index, 1000, 1000).expect("render page for printing");
    let mut pixels = page.bgra_bytes;
    for pixel in pixels.chunks_exact_mut(4) {
        pixel.swap(0, 2);
    }
    RgbaImage::from_raw(page.width, page.height, pixels).expect("bitmap")
}

impl DesktopAdapter for RecordingPrinter {
    fn print_document(&self, job: &PrintJob) -> Result<PrintOutcome, CoreError> {
        if let Some(action) = self.while_printing.lock().unwrap().take() {
            action();
        }
        self.printouts.lock().unwrap().push(Printout {
            title: job.title().to_string(),
            pages: (0..job.page_count()).map(|index| print_page(job, index)).collect(),
        });
        Ok(PrintOutcome::Printed)
    }

    fn share_via_default_mail(&self, _: &Path, _: &str) -> Result<Option<String>, CoreError> {
        Ok(None)
    }

    fn copy_file_to_clipboard(&self, _: &Path) -> Result<(), CoreError> {
        Ok(())
    }

    fn open_url_in_browser(&self, _: &str) -> Result<(), CoreError> {
        Ok(())
    }

    fn open_default_apps_settings(&self) -> Result<(), CoreError> {
        Ok(())
    }

    fn opens_with_jazzdocs(&self, _: &str) -> Result<bool, CoreError> {
        Ok(false)
    }

    fn reveal_in_explorer(&self, _: &Path) -> Result<(), CoreError> {
        Ok(())
    }
}
