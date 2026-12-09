
import {
    PDFJS_URL,
    PDFJS_WORKER_URL
} from "./config.js";

const elements = {
    documentTitle: document.getElementById("documentTitle"),
    documentMeta: document.getElementById("documentMeta"),
    pageCount: document.getElementById("pageCount"),
    renderStatus: document.getElementById("renderStatus"),
    canvasViewport: document.getElementById("canvasViewport"),
    pagesGrid: document.getElementById("pagesGrid"),
    loadingMessage: document.getElementById("loadingMessage"),
    errorMessage: document.getElementById("errorMessage"),
    zoomIn: document.getElementById("zoomIn"),
    zoomOut: document.getElementById("zoomOut"),
    resetZoom: document.getElementById("resetZoom"),
    zoomPercentage: document.getElementById("zoomPercentage"),
    thumbnailList: document.getElementById("thumbnailList"),
    thumbnailCount: document.getElementById("thumbnailCount"),
    toggleSidebar: document.getElementById("toggleSidebar"),
    workspaceBody: document.getElementById("workspaceBody"),
    fitAll: document.getElementById("fitAll"),
    fitWidth: document.getElementById("fitWidth"),
    gridColumns: document.getElementById("gridColumns"),
};

const MAX_CONCURRENT_RENDERS = 2;
const MAX_ZOOM = 10; // 1000%
const MAX_CONCURRENT_THUMBNAIL_RENDERS = 1;

/*
 * High-resolution rendering limits.
 * Each main PDF page is rendered once.
 * Zooming enlarges the existing high-resolution canvas.
 */
const RENDER_QUALITY_MULTIPLIER = 1.25;
const MAX_PAGE_CANVAS_PIXELS = 32_000_000;
const MAX_PAGE_CANVAS_DIMENSION = 16_000;

const MIN_ZOOM = 0.10;

const ZOOM_STEP = 1.2;

let pdf = null;
let pageElements = new Map();

let renderQueue = [];
let activeRenders = 0;
let pageObserver = null;
let renderedPages = 0;

let thumbnailObserver = null;
let thumbnailQueue = [];
let activeThumbnailRenders = 0;

let selectedPageNumber = 1;

let canvasScale = 1;
let canvasTranslateX = 0;
let canvasTranslateY = 0;

let isSpacePressed = false;
let isPanning = false;
let panPointerId = null;
let lastPointerX = 0;
let lastPointerY = 0;


/* --------------------------------------------------
   Canvas transformation
-------------------------------------------------- */

function updateCanvasTransform() {
    elements.pagesGrid.style.transform =
        `translate(${canvasTranslateX}px, ${canvasTranslateY}px) scale(${canvasScale})`;

    elements.zoomPercentage.textContent =
        `${Math.round(canvasScale * 100)}%`;

    updateSelectedPageFromViewport();
}


function zoomCanvas(newScale, clientX, clientY) {
    newScale = Math.max(
        MIN_ZOOM,
        Math.min(MAX_ZOOM, newScale)
    );

    const oldScale = canvasScale;

    if (newScale === oldScale) return;

    const viewportRect =
        elements.canvasViewport.getBoundingClientRect();

    const gridOriginX = elements.pagesGrid.offsetLeft;
    const gridOriginY = elements.pagesGrid.offsetTop;

    const pointerX =
        clientX - viewportRect.left - gridOriginX - canvasTranslateX;

    const pointerY =
        clientY - viewportRect.top - gridOriginY - canvasTranslateY;

    const contentX = pointerX / oldScale;
    const contentY = pointerY / oldScale;

    canvasTranslateX =
        clientX - viewportRect.left - gridOriginX - contentX * newScale;

    canvasTranslateY =
        clientY - viewportRect.top - gridOriginY - contentY * newScale;

    canvasScale = newScale;

    updateCanvasTransform();

}


function zoomAtViewportCenter(newScale) {
    const rect = elements.canvasViewport.getBoundingClientRect();

    zoomCanvas(
        newScale,
        rect.left + rect.width / 2,
        rect.top + rect.height / 2
    );
}


function resetCanvasZoom() {
    canvasScale = 1;
    canvasTranslateX = 0;
    canvasTranslateY = 0;

    updateCanvasTransform();
}

function fitCanvas(mode) {
    const viewport = elements.canvasViewport;
    const grid = elements.pagesGrid;

    if (!viewport || !grid || !grid.children.length) {
        return;
    }

    // Available viewport dimensions, excluding padding.
    const styles = window.getComputedStyle(viewport);

    const paddingLeft = parseFloat(styles.paddingLeft) || 0;
    const paddingRight = parseFloat(styles.paddingRight) || 0;
    const paddingTop = parseFloat(styles.paddingTop) || 0;
    const paddingBottom = parseFloat(styles.paddingBottom) || 0;

    const availableWidth =
        viewport.clientWidth - paddingLeft - paddingRight;

    const availableHeight =
        viewport.clientHeight - paddingTop - paddingBottom;

    // offsetWidth and offsetHeight are not affected by CSS transforms.
    const gridWidth = grid.offsetWidth;
    const gridHeight = grid.offsetHeight;

    if (
        !availableWidth ||
        !availableHeight ||
        !gridWidth ||
        !gridHeight
    ) {
        return;
    }

    let newScale;

    if (mode === "width") {
        newScale = availableWidth / gridWidth;
    } else {
        const widthScale = availableWidth / gridWidth;
        const heightScale = availableHeight / gridHeight;

        newScale = Math.min(widthScale, heightScale);
    }

    // Respect the existing zoom limits.
    newScale = Math.max(
        MIN_ZOOM,
        Math.min(MAX_ZOOM, newScale)
    );

    // Find the grid's original position, accounting for its
    // current translation.
    const viewportRect = viewport.getBoundingClientRect();
    const gridRect = grid.getBoundingClientRect();

    const originalLeft =
        gridRect.left - viewportRect.left - canvasTranslateX;

    const originalTop =
        gridRect.top - viewportRect.top - canvasTranslateY;

    // Centre Fit All; align Fit Width to the top-left content area.
    let targetLeft = paddingLeft;
    let targetTop = paddingTop;

    if (mode === "all") {
        targetLeft += Math.max(
            0,
            (availableWidth - gridWidth * newScale) / 2
        );

        targetTop += Math.max(
            0,
            (availableHeight - gridHeight * newScale) / 2
        );
    }

    canvasScale = newScale;

    canvasTranslateX = targetLeft - originalLeft;
    canvasTranslateY = targetTop - originalTop;

    updateCanvasTransform();
}

function updateGridColumns(value) {
    if (value === "auto") {
        // Restore responsive CSS grid rules.
        elements.pagesGrid.style.gridTemplateColumns = "";
    } else {
        const columns = Number(value);

        if (columns >= 1 && columns <= 10) {
            elements.pagesGrid.style.gridTemplateColumns =
                `repeat(${columns}, minmax(0, 1fr))`;
        }
    }

    updateCanvasTransform();
}


/* --------------------------------------------------
   Mouse wheel zoom
-------------------------------------------------- */

elements.canvasViewport.addEventListener(
    "wheel",
    (event) => {
        event.preventDefault();

        const zoomFactor = Math.exp(-event.deltaY * 0.0015);

        zoomCanvas(
            canvasScale * zoomFactor,
            event.clientX,
            event.clientY
        );
    },
    { passive: false }
);


/* --------------------------------------------------
   Zoom buttons
-------------------------------------------------- */

elements.zoomIn.addEventListener("click", () => {
    zoomAtViewportCenter(canvasScale * ZOOM_STEP);
});

elements.zoomOut.addEventListener("click", () => {
    zoomAtViewportCenter(canvasScale / ZOOM_STEP);
});

elements.fitAll.addEventListener("click", () => {
    fitCanvas("all");
});

elements.fitWidth.addEventListener("click", () => {
    fitCanvas("width");
});

elements.gridColumns.addEventListener("change", (event) => {
    updateGridColumns(event.target.value);
});

elements.resetZoom.addEventListener("click", resetCanvasZoom);


/* --------------------------------------------------
   Thumbnail sidebar toggle
-------------------------------------------------- */

elements.toggleSidebar.addEventListener("click", () => {

    const isCollapsed =
        elements.workspaceBody.classList.toggle("sidebar-collapsed");

    if (isCollapsed) {
        elements.toggleSidebar.textContent = "›";
        elements.toggleSidebar.title = "Show page thumbnails";
        elements.toggleSidebar.setAttribute(
            "aria-label",
            "Show page thumbnails"
        );
    } else {
        elements.toggleSidebar.textContent = "‹";
        elements.toggleSidebar.title = "Hide page thumbnails";
        elements.toggleSidebar.setAttribute(
            "aria-label",
            "Hide page thumbnails"
        );
    }

});


/* --------------------------------------------------
   Space key for canvas movement
-------------------------------------------------- */

window.addEventListener("keydown", (event) => {
    if (
        event.code === "Space" &&
        !event.repeat &&
        !["INPUT", "TEXTAREA"].includes(
            document.activeElement.tagName
        )
    ) {
        isSpacePressed = true;
        event.preventDefault();
    }
});


window.addEventListener("keyup", (event) => {
    if (event.code === "Space") {
        isSpacePressed = false;
    }
});


window.addEventListener("blur", () => {
    isSpacePressed = false;
    stopPanning();
});


/* --------------------------------------------------
   Start canvas movement
   Left mouse, middle mouse, or Space + drag
-------------------------------------------------- */

elements.canvasViewport.addEventListener(
    "pointerdown",
    (event) => {
        const shouldPan =
            event.button === 1 ||
            event.button === 0;

        if (!shouldPan) return;

        event.preventDefault();

        isPanning = true;
        panPointerId = event.pointerId;

        lastPointerX = event.clientX;
        lastPointerY = event.clientY;

        elements.canvasViewport.classList.add("is-panning");

        elements.canvasViewport.setPointerCapture(event.pointerId);
    }
);


/* --------------------------------------------------
   Move canvas
-------------------------------------------------- */

elements.canvasViewport.addEventListener(
    "pointermove",
    (event) => {
        if (
            !isPanning ||
            event.pointerId !== panPointerId
        ) {
            return;
        }

        const deltaX = event.clientX - lastPointerX;
        const deltaY = event.clientY - lastPointerY;

        canvasTranslateX += deltaX;
        canvasTranslateY += deltaY;

        lastPointerX = event.clientX;
        lastPointerY = event.clientY;

        updateCanvasTransform();
    }
);


/* --------------------------------------------------
   Stop canvas movement
-------------------------------------------------- */

function stopPanning() {
    if (
        isPanning &&
        panPointerId !== null &&
        elements.canvasViewport.hasPointerCapture(panPointerId)
    ) {
        elements.canvasViewport.releasePointerCapture(panPointerId);
    }

    isPanning = false;
    panPointerId = null;

    elements.canvasViewport.classList.remove("is-panning");
}


elements.canvasViewport.addEventListener("pointerup", stopPanning);
elements.canvasViewport.addEventListener("pointercancel", stopPanning);
elements.canvasViewport.addEventListener("lostpointercapture", stopPanning);


/* --------------------------------------------------
   PDF.js initialization
-------------------------------------------------- */

async function initializePDFJS() {
    const pdfjsLib = await import(PDFJS_URL);

    pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER_URL;

    return pdfjsLib;
}


/* --------------------------------------------------
   Error handling
-------------------------------------------------- */

function showError(message) {
    if (elements.errorMessage) {
        elements.errorMessage.textContent = message;
        elements.errorMessage.hidden = false;
    }

    if (elements.renderStatus) {
        elements.renderStatus.textContent = "Error";
    }

    console.error("PDF viewer error:", message);
}


/* --------------------------------------------------
   Document loading
-------------------------------------------------- */

async function loadDocument() {
    try {
        const params = new URLSearchParams(window.location.search);
        const documentId = params.get("id");

        if (!documentId) {
            throw new Error("Document ID is missing from the URL.");
        }

        if (!window.DocumentAccess) {
            throw new Error("Document access system is unavailable.");
        }

        const documentData =
            await window.DocumentAccess.getDocument(documentId);

        if (documentData.type !== "pdf") {
            throw new Error("This viewer supports PDF documents only.");
        }

        if (documentData.preview !== true) {
            throw new Error("Preview is not enabled for this document.");
        }

        const allowed =
            await window.DocumentAccess.requestAccess(documentData);

        if (!allowed) {
            throw new Error("Document access was cancelled or denied.");
        }

        if (elements.documentTitle) {
            elements.documentTitle.textContent = documentData.title;
        }

        if (elements.documentMeta) {
            elements.documentMeta.textContent =
                documentData.category || "PDF Document";
        }

        if (!documentData.file) {
            throw new Error(
                `PDF file path is missing for document: ${documentId}`
            );
        }

        const fileUrl = new URL(
            documentData.file,
            document.baseURI
        ).href;

        console.log("PDF file path:", documentData.file);
        console.log("Resolved PDF URL:", fileUrl);

        const pdfjsLib = await initializePDFJS();

        if (elements.renderStatus) {
            elements.renderStatus.textContent = "Opening PDF...";
        }

        const loadingTask = pdfjsLib.getDocument({
            url: fileUrl
        });

        pdf = await loadingTask.promise;

        if (elements.pageCount) {
            elements.pageCount.textContent = `${pdf.numPages} pages`;
        }

        if (elements.documentMeta) {
            elements.documentMeta.textContent =
                `${pdf.numPages} pages · ${documentData.category || "PDF"}`;
        }

        createPagePlaceholders();

    } catch (error) {
        console.error("PDF viewer error:", error);
        showError(error.message || "Unable to open PDF document.");
    }
}


/* --------------------------------------------------
   Create page placeholders
-------------------------------------------------- */

function createPagePlaceholders() {
    if (elements.loadingMessage) {
        elements.loadingMessage.remove();
    }

    const pageFragment = document.createDocumentFragment();
    const thumbnailFragment = document.createDocumentFragment();

    for (
        let pageNumber = 1;
        pageNumber <= pdf.numPages;
        pageNumber++
    ) {
        /* Main canvas page placeholder */

        const pageCard = document.createElement("div");
        pageCard.className = "pdf-page";

        const label = document.createElement("div");
        label.className = "page-label";
        label.textContent = `PAGE ${pageNumber}`;

        const status = document.createElement("div");
        status.className = "page-status";
        status.textContent = "Waiting to render...";

        pageCard.appendChild(label);
        pageCard.appendChild(status);

        pageFragment.appendChild(pageCard);


        /* Sidebar thumbnail placeholder */

        const thumbnailItem = document.createElement("button");
        thumbnailItem.type = "button";
        thumbnailItem.className = "thumbnail-item";
        thumbnailItem.dataset.pageNumber = pageNumber;

        thumbnailItem.setAttribute(
            "aria-label",
            `Go to page ${pageNumber}`
        );

        const thumbnailPreview = document.createElement("div");
        thumbnailPreview.className = "thumbnail-preview";

        const thumbnailStatus = document.createElement("div");
        thumbnailStatus.className = "thumbnail-status";
        thumbnailStatus.textContent = "Loading...";

        thumbnailPreview.appendChild(thumbnailStatus);

        const thumbnailNumber = document.createElement("span");
        thumbnailNumber.className = "thumbnail-number";
        thumbnailNumber.textContent = `Page ${pageNumber}`;

        thumbnailItem.appendChild(thumbnailPreview);
        thumbnailItem.appendChild(thumbnailNumber);

        thumbnailFragment.appendChild(thumbnailItem);


        /* Store page and thumbnail data */

        pageElements.set(pageNumber, {
            element: pageCard,
            status,

            canvas: null,
            rendered: false,
            rendering: false,
            isVisible: false,
            renderScale: 0,

            thumbnailItem,
            thumbnailPreview,
            thumbnailStatus,
            thumbnailCanvas: null,

            thumbnailRendered: false,
            thumbnailRendering: false,
            thumbnailVisible: false,
            releaseThumbnailAfterRender: false
        });
    }

    elements.pagesGrid.appendChild(pageFragment);
    elements.thumbnailList.replaceChildren(thumbnailFragment);

    if (elements.thumbnailCount) {
        elements.thumbnailCount.textContent = pdf.numPages;
    }

    if (elements.renderStatus) {
        elements.renderStatus.textContent = "Preparing pages...";
    }

    selectPage(1, false);

    observePages();
    observeThumbnails();
}


/* --------------------------------------------------
   Observe thumbnail visibility
-------------------------------------------------- */

function observeThumbnails() {
    thumbnailObserver = new IntersectionObserver(
        (entries) => {
            entries.forEach(entry => {
                const pageNumber = Number(
                    entry.target.dataset.pageNumber
                );

                const pageData = pageElements.get(pageNumber);

                if (!pageData) return;

                if (entry.isIntersecting) {
                    pageData.thumbnailVisible = true;
                    pageData.releaseThumbnailAfterRender = false;

                    if (
                        !pageData.thumbnailRendered &&
                        !pageData.thumbnailRendering
                    ) {
                        queueThumbnailRender(pageNumber);
                    }

                } else {
                    pageData.thumbnailVisible = false;

                    if (pageData.thumbnailRendering) {
                        pageData.releaseThumbnailAfterRender = true;

                    } else if (pageData.thumbnailRendered) {
                        releaseThumbnail(pageNumber);
                    }
                }
            });
        },
        {
            root: elements.thumbnailList,
            rootMargin: "250px",
            threshold: 0.01
        }
    );

    pageElements.forEach((pageData, pageNumber) => {
        pageData.thumbnailItem.dataset.pageNumber = pageNumber;
        thumbnailObserver.observe(pageData.thumbnailItem);
    });
}


/* --------------------------------------------------
   Add thumbnail to rendering queue
-------------------------------------------------- */

function queueThumbnailRender(pageNumber) {
    const pageData = pageElements.get(pageNumber);

    if (
        !pageData ||
        pageData.thumbnailRendered ||
        pageData.thumbnailRendering ||
        thumbnailQueue.includes(pageNumber)
    ) {
        return;
    }

    thumbnailQueue.push(pageNumber);

    processThumbnailQueue();
}


/* --------------------------------------------------
   Process thumbnail queue
-------------------------------------------------- */

function processThumbnailQueue() {
    while (
        activeThumbnailRenders < MAX_CONCURRENT_THUMBNAIL_RENDERS &&
        thumbnailQueue.length > 0
    ) {
        const pageNumber = thumbnailQueue.shift();
        const pageData = pageElements.get(pageNumber);

        if (
            !pageData ||
            pageData.thumbnailRendered ||
            pageData.thumbnailRendering ||
            !pageData.thumbnailVisible
        ) {
            continue;
        }

        activeThumbnailRenders++;

        renderThumbnail(pageNumber)
            .catch(error => {
                console.error(
                    `Thumbnail rendering error on page ${pageNumber}:`,
                    error
                );
            })
            .finally(() => {
                activeThumbnailRenders--;
                processThumbnailQueue();
            });
    }
}


/* --------------------------------------------------
   Render individual thumbnail
-------------------------------------------------- */

async function renderThumbnail(pageNumber) {
    const pageData = pageElements.get(pageNumber);

    if (
        !pageData ||
        pageData.thumbnailRendered ||
        pageData.thumbnailRendering
    ) {
        return;
    }

    pageData.thumbnailRendering = true;
    pageData.thumbnailStatus.textContent = "Loading...";

    try {
        const page = await pdf.getPage(pageNumber);

        const viewport = page.getViewport({
            scale: 0.2
        });

        const canvas = document.createElement("canvas");

        const context = canvas.getContext("2d", {
            alpha: false
        });

        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);

        const renderTask = page.render({
            canvasContext: context,
            viewport
        });

        await renderTask.promise;

        pageData.thumbnailCanvas = canvas;

        pageData.thumbnailPreview.style.aspectRatio =
            `${viewport.width} / ${viewport.height}`;

        pageData.thumbnailPreview.appendChild(canvas);
        pageData.thumbnailStatus.remove();

        pageData.thumbnailRendered = true;

    } catch (error) {
        pageData.thumbnailStatus.textContent = "Failed";
        throw error;

    } finally {
        pageData.thumbnailRendering = false;

        if (
            pageData.releaseThumbnailAfterRender ||
            !pageData.thumbnailVisible
        ) {
            releaseThumbnail(pageNumber);
        }
    }
}


/* --------------------------------------------------
   Release off-screen thumbnail canvas
-------------------------------------------------- */

function releaseThumbnail(pageNumber) {
    const pageData = pageElements.get(pageNumber);

    if (!pageData || !pageData.thumbnailRendered) {
        return;
    }

    if (pageData.thumbnailCanvas) {
        pageData.thumbnailCanvas.width = 0;
        pageData.thumbnailCanvas.height = 0;
        pageData.thumbnailCanvas.remove();
        pageData.thumbnailCanvas = null;
    }

    pageData.thumbnailRendered = false;

    pageData.thumbnailPreview.appendChild(
        pageData.thumbnailStatus
    );

    pageData.thumbnailStatus.textContent = "Scroll to load";
}


/* --------------------------------------------------
   Select a page
-------------------------------------------------- */

function selectPage(pageNumber, scrollToPage = false) {
    const pageData = pageElements.get(pageNumber);

    if (!pageData) return;

    selectedPageNumber = pageNumber;

    pageElements.forEach((data, number) => {
        data.thumbnailItem.classList.toggle(
            "selected",
            number === pageNumber
        );
    });

    /* Keep selected thumbnail visible in its sidebar. */

    const listRect = elements.thumbnailList.getBoundingClientRect();
    const itemRect = pageData.thumbnailItem.getBoundingClientRect();

    if (itemRect.top < listRect.top) {
        elements.thumbnailList.scrollTop += itemRect.top - listRect.top;

    } else if (itemRect.bottom > listRect.bottom) {
        elements.thumbnailList.scrollTop += itemRect.bottom - listRect.bottom;
    }

    /*
       Navigate by changing canvas translation only.
       Do not change canvasScale here.
    */

    if (scrollToPage) {
        const canvasRect =
            elements.canvasViewport.getBoundingClientRect();

        const pageRect =
            pageData.element.getBoundingClientRect();

        const canvasCenterX =
            canvasRect.left + canvasRect.width / 2;

        const canvasCenterY =
            canvasRect.top + canvasRect.height / 2;

        const pageCenterX =
            pageRect.left + pageRect.width / 2;

        const pageCenterY =
            pageRect.top + pageRect.height / 2;

        canvasTranslateX += canvasCenterX - pageCenterX;
        canvasTranslateY += canvasCenterY - pageCenterY;

        updateCanvasTransform();
    }
}


/* --------------------------------------------------
   Thumbnail click navigation
-------------------------------------------------- */

elements.thumbnailList.addEventListener("click", (event) => {
    const thumbnail = event.target.closest(".thumbnail-item");

    if (!thumbnail) return;

    const pageNumber = Number(
        thumbnail.dataset.pageNumber
    );

    selectPage(pageNumber, true);
});


/* --------------------------------------------------
   Detect currently visible page
-------------------------------------------------- */

function updateSelectedPageFromViewport() {
    if (!pdf || pageElements.size === 0) return;

    const viewportRect =
        elements.canvasViewport.getBoundingClientRect();

    const viewportCenterY =
        viewportRect.top + viewportRect.height / 2;

    const viewportCenterX =
        viewportRect.left + viewportRect.width / 2;

    let closestPage = null;
    let closestDistance = Infinity;

    pageElements.forEach((pageData, pageNumber) => {
        const rect = pageData.element.getBoundingClientRect();

        if (
            rect.bottom <= viewportRect.top ||
            rect.top >= viewportRect.bottom ||
            rect.right <= viewportRect.left ||
            rect.left >= viewportRect.right
        ) {
            return;
        }

        const pageCenterY = rect.top + rect.height / 2;
        const pageCenterX = rect.left + rect.width / 2;

        const distance = Math.hypot(
            pageCenterX - viewportCenterX,
            pageCenterY - viewportCenterY
        );

        if (distance < closestDistance) {
            closestDistance = distance;
            closestPage = pageNumber;
        }
    });

    if (
        closestPage !== null &&
        closestPage !== selectedPageNumber
    ) {
        selectPage(closestPage, false);
    }
}


/* --------------------------------------------------
   Update selected thumbnail when canvas scrolls
-------------------------------------------------- */

elements.canvasViewport.addEventListener(
    "scroll",
    updateSelectedPageFromViewport,
    { passive: true }
);





/* --------------------------------------------------
   Observe pages entering the viewport
-------------------------------------------------- */

function observePages() {
    pageObserver = new IntersectionObserver(
        (entries) => {
            entries.forEach(entry => {
                const pageNumber = Number(
                    entry.target.dataset.pageNumber
                );

                const pageData = pageElements.get(pageNumber);

                if (!pageData) return;

                if (entry.isIntersecting) {
                    pageData.isVisible = true;

                    if (
                        !pageData.rendered &&
                        !pageData.rendering
                    ) {
                        queuePageRender(pageNumber);
                    }
                } else {
                    // Do not delete the rendered canvas.
                    // Keep it available when the user returns.
                    pageData.isVisible = false;
                }
            });

            updateSelectedPageFromViewport();
        },
        {
            root: elements.canvasViewport,
            rootMargin: "600px",
            threshold: 0.01
        }
    );

    pageElements.forEach((pageData, pageNumber) => {
        pageData.element.dataset.pageNumber = pageNumber;
        pageObserver.observe(pageData.element);
    });
}


/* --------------------------------------------------
   Add page to rendering queue
-------------------------------------------------- */

function queuePageRender(pageNumber) {
    const pageData = pageElements.get(pageNumber);

    if (
        !pageData ||
        pageData.rendering ||
        pageData.rendered ||
        renderQueue.includes(pageNumber)
    ) {
        return;
    }

    renderQueue.push(pageNumber);
    processRenderQueue();
}


/* --------------------------------------------------
   Process rendering queue
-------------------------------------------------- */

function processRenderQueue() {
    while (
        activeRenders < MAX_CONCURRENT_RENDERS &&
        renderQueue.length > 0
    ) {
        const pageNumber = renderQueue.shift();
        const pageData = pageElements.get(pageNumber);

        if (
            !pageData ||
            pageData.rendering ||
            pageData.rendered ||
            !pageData.isVisible
        ) {
            continue;
        }

        activeRenders++;

        renderPage(pageNumber)
            .catch(error => {
                console.error(
                    `Error rendering page ${pageNumber}:`,
                    error
                );
            })
            .finally(() => {
                activeRenders--;
                updateRenderStatus();
                processRenderQueue();
            });
    }
}


/* --------------------------------------------------
   Render individual PDF page
-------------------------------------------------- */

async function renderPage(pageNumber) {
    const pageData = pageElements.get(pageNumber);

    // Never render an already-rendered page again.
    if (
        !pageData ||
        pageData.rendering ||
        pageData.rendered
    ) {
        return;
    }

    pageData.rendering = true;
    pageData.status.textContent = "Rendering high-quality page...";

    try {
        const page = await pdf.getPage(pageNumber);

        // Original PDF dimensions.
        const baseViewport = page.getViewport({
            scale: 1
        });

        // Actual displayed page width.
        const displayWidth = pageData.element.clientWidth;

        if (!displayWidth) {
            throw new Error("Page width is not available.");
        }

        // Screen pixel density.
        const devicePixelRatio = Math.max(
            1,
            window.devicePixelRatio || 1
        );

        // Resolution required for maximum zoom.
        const requiredPixelWidth =
            displayWidth *
            MAX_ZOOM *
            devicePixelRatio *
            RENDER_QUALITY_MULTIPLIER;

        const requiredScale =
            requiredPixelWidth / baseViewport.width;

        // Maximum scale allowed by the pixel limit.
        const maxScaleByPixels = Math.sqrt(
            MAX_PAGE_CANVAS_PIXELS /
            (baseViewport.width * baseViewport.height)
        );

        // Maximum scale allowed by canvas dimensions.
        const maxScaleByDimension = Math.min(
            MAX_PAGE_CANVAS_DIMENSION / baseViewport.width,
            MAX_PAGE_CANVAS_DIMENSION / baseViewport.height
        );

        // Choose the highest safe rendering resolution.
        const renderScale = Math.max(
            1,
            Math.min(
                requiredScale,
                maxScaleByPixels,
                maxScaleByDimension
            )
        );

        console.log(
            `Page ${pageNumber} rendering scale:`,
            renderScale
        );

        const viewport = page.getViewport({
            scale: renderScale
        });

        const canvas = document.createElement("canvas");

        const context = canvas.getContext("2d", {
            alpha: false
        });

        if (!context) {
            throw new Error("Unable to create canvas context.");
        }

        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);

        pageData.element.style.aspectRatio =
            `${viewport.width} / ${viewport.height}`;

        const renderTask = page.render({
            canvasContext: context,
            viewport
        });

        await renderTask.promise;

        // Store the completed canvas permanently.
        pageData.canvas = canvas;
        pageData.rendered = true;
        pageData.renderScale = renderScale;

        pageData.status.textContent = "";

        pageData.element.appendChild(canvas);

        renderedPages++;

        console.log(
            `Page ${pageNumber} rendered successfully:`,
            `${canvas.width} x ${canvas.height}`,
            `(${(canvas.width * canvas.height / 1_000_000).toFixed(2)} MP)`
        );

    } catch (error) {
        pageData.status.textContent = "Rendering failed";

        console.error(
            `Error rendering page ${pageNumber}:`,
            error
        );

        throw error;

    } finally {
        pageData.rendering = false;
    }

    updateRenderStatus();
}


/* --------------------------------------------------
   Release off-screen page canvas
-------------------------------------------------- */

function releasePage(pageNumber) {
    
}


/* --------------------------------------------------
   Rendering status
-------------------------------------------------- */

function updateRenderStatus() {
    if (!pdf || !elements.renderStatus) return;

    const pending = pdf.numPages - renderedPages;

    if (pending === 0) {
        elements.renderStatus.textContent = "All pages rendered";

    } else {
        elements.renderStatus.textContent =
            `${renderedPages} rendered · ${pending} pending`;
    }
}


/* --------------------------------------------------
   Start application
-------------------------------------------------- */

updateCanvasTransform();
loadDocument();
