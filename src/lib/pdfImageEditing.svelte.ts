import type { PdfImagePlacement, PdfNormalizedRect } from "./ipc";
import {
  clampImageRect,
  clampImageResizeRect,
  DEFAULT_IMAGE_HEIGHT_NORM,
  DEFAULT_IMAGE_WIDTH_NORM,
  nextUniqueImageId,
} from "./pdfContentEdits";
import { pageElementOf, PdfBoxDrag, type PdfBoxDragMode, type WindowDrag } from "./pdfDrag.svelte";
import type { PdfPageView } from "./pdfPageView.svelte";
import type { PdfTools } from "./pdfTools.svelte";
import type { PdfViewerHost } from "./pdfViewerHost";
import { groupByPage } from "./pdfViewport";

export interface PdfImageEditingOptions {
  view: PdfPageView;
  tools: PdfTools;
  windowDrag: WindowDrag;
  /** Commits what the user is typing elsewhere on the pages. */
  commitTyping: () => Promise<void>;
  /** An image is selected now, so nothing else may be. */
  onSelect: () => void;
  onError: (message: string) => void;
}

/**
 * Inserting, moving, resizing and deleting images. Create it while the viewer component
 * initializes.
 */
export class PdfImageEditing {
  private readonly host: PdfViewerHost;
  private readonly options: PdfImageEditingOptions;
  private readonly drag: PdfBoxDrag;
  private selectedId = $state<string | null>(null);
  private readonly imagesByPage = $derived.by(() => groupByPage(this.host.session.images));

  constructor(host: PdfViewerHost, options: PdfImageEditingOptions) {
    this.host = host;
    this.options = options;
    this.drag = new PdfBoxDrag(options.windowDrag, {
      clampMove: clampImageRect,
      clampResize: clampImageResizeRect,
      onDrop: (id, rect) => {
        const { session } = this.host;
        session.setImages(session.images.map((img) => (img.id === id ? { ...img, rect } : img)));
      },
    });
    // Undo and Redo can remove the selected image.
    $effect(() => {
      if (this.selectedId && !this.host.session.images.some((img) => img.id === this.selectedId)) {
        this.selectedId = null;
      }
    });
  }

  get isDragging(): boolean {
    return this.drag.isActive;
  }

  reset(): void {
    this.selectedId = null;
    this.drag.cancel();
  }

  onPage(pageIndex: number): PdfImagePlacement[] {
    return this.imagesByPage.get(pageIndex) ?? [];
  }

  /** Where the image is shown, which differs from where it is stored while the user drags it. */
  shownRect(img: PdfImagePlacement): PdfNormalizedRect {
    return this.drag.rectOf(img.id) ?? img.rect;
  }

  get hasSelected(): boolean {
    return this.selectedId !== null;
  }

  isSelected(img: PdfImagePlacement): boolean {
    return this.selectedId === img.id;
  }

  deselect(): void {
    this.selectedId = null;
  }

  select(id: string): void {
    this.options.onSelect();
    this.selectedId = id;
  }

  startDrag(event: MouseEvent, img: PdfImagePlacement, mode: PdfBoxDragMode): void {
    const pageEl = pageElementOf(event);
    if (event.button !== 0 || !pageEl) return;
    event.stopPropagation();
    event.preventDefault();
    void this.options.commitTyping();
    this.select(img.id);
    this.drag.start(event, pageEl, img, mode);
  }

  delete(id: string): void {
    const { session } = this.host;
    if (!session.images.some((img) => img.id === id)) return;
    if (this.selectedId === id) this.selectedId = null;
    session.setImages(session.images.filter((img) => img.id !== id));
  }

  deleteSelected(): void {
    if (this.selectedId !== null) this.delete(this.selectedId);
  }

  /** Lets the user pick an image and puts it on the page they are looking at. */
  async insert(): Promise<void> {
    const { ipc, session } = this.host;
    const { docId } = session;
    if (session.locked || !docId) return;
    await this.options.commitTyping();
    try {
      const imagePath = await ipc.pickOpenImagePath();
      if (!imagePath || this.host.session.docId !== docId) return;
      const imageDataUrl = await ipc.readImageAsDataUrl(imagePath);
      if (this.host.session.docId !== docId) return;
      const { images } = this.host.session;
      const id = nextUniqueImageId(images);
      const created: PdfImagePlacement = {
        id,
        pageIndex: this.options.view.pageInView(),
        rect: clampImageRect({
          left: 0.36,
          top: 0.38,
          width: DEFAULT_IMAGE_WIDTH_NORM,
          height: DEFAULT_IMAGE_HEIGHT_NORM,
        }),
        imageDataUrl,
      };
      this.host.session.setImages([...images, created]);
      this.options.tools.putDown();
      this.select(id);
    } catch (err) {
      this.options.onError(err instanceof Error ? err.message : String(err));
    }
  }
}
