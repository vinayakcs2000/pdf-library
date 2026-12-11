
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
    prevPage: document.getElementById("prevPage"),
    nextPage: document.getElementById("nextPage"),
    currentPageInput: document.getElementById("currentPageInput"),
    totalPages: document.getElementById("totalPages"),
    fitAll: document.getElementById("fitAll"),
    fitWidth: document.getElementById("fitWidth"),
    gridColumns: document.getElementById("gridColumns"),
    fullscreenToggle: document.getElementById("fullscreenToggle"),
    presentationToggle: document.getElementById("presentationToggle"),
    transitionSettingsToggle:
    document.getElementById("transitionSettingsToggle"),

    transitionSettingsPanel:
        document.getElementById("transitionSettingsPanel"),

    transitionEffect:
        document.getElementById("transitionEffect"),

    transitionDuration:
        document.getElementById("transitionDuration"),

    transitionDirection:
        document.getElementById("transitionDirection"),

    previewTransition:
        document.getElementById("previewTransition"),
    pageDisplayMode: document.getElementById("pageDisplayMode"),

    transitionDirectionGroup:
        document.getElementById("transitionDirectionGroup"),

    textSelectionToggle: document.getElementById("textSelectionToggle"),
    ocrPanelToggle: document.getElementById("ocrPanelToggle"),
    ocrPanel: document.getElementById("ocrPanel"),
    ocrCurrentPage: document.getElementById("ocrCurrentPage"),
    ocrAllPages: document.getElementById("ocrAllPages"),
    ocrClearPage: document.getElementById("ocrClearPage"),
    ocrClearAll: document.getElementById("ocrClearAll"),
    ocrStatus: document.getElementById("ocrStatus"),
    ocrOutput: document.getElementById("ocrOutput"),
        // Document search
    documentSearchForm: document.getElementById("documentSearchForm"),
    documentSearchInput: document.getElementById("documentSearchInput"),
    documentSearchButton: document.getElementById("documentSearchButton"),
    documentSearchClear: document.getElementById("documentSearchClear"),
    documentSearchStatus: document.getElementById("documentSearchStatus"),
    documentSearchResults: document.getElementById("documentSearchResults"),
};

const MAX_CONCURRENT_RENDERS = 2;
const MAX_ZOOM = 10; // 1000%
const MAX_CONCURRENT_THUMBNAIL_RENDERS = 1;

/*
 * High-resolution rendering limits.
 * Each main PDF page is rendered once.
 * Zooming enlarges the existing high-resolution canvas.
 */
// const RENDER_QUALITY_MULTIPLIER = 1.25;
// const MAX_PAGE_CANVAS_PIXELS = 32_000_000;
// const MAX_PAGE_CANVAS_DIMENSION = 16_000;


const RENDER_QUALITY_MULTIPLIER = 1.1;
const MAX_PAGE_CANVAS_PIXELS = 16_000_000;
const MAX_PAGE_CANVAS_DIMENSION = 12_000;

const MIN_ZOOM = 0.050;

const ZOOM_STEP = 1.2;

const MAX_FLIP_SNAPSHOT_CACHE = 8;

let pdf = null;
let pdfjsLib = null;
let pageElements = new Map();

// Native PDF text selection and OCR are intentionally independent features.
let textSelectionEnabled = false;
let ocrWorker = null;
let ocrBusy = false;
let ocrDatabasePromise = null;
const OCR_DB_NAME = "figmaview-ocr";
const OCR_DB_VERSION = 1;
const OCR_STORE_NAME = "pages";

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

let currentDocumentId = null;

// Document search state
let documentSearchResults = [];
let activeSearchQuery = "";
let activeSearchResultIndex = -1;

let preferenceSaveTimer = null;
let isRestoringPreferences = false;

let isSpacePressed = false;
let isPanning = false;
let panPointerId = null;
let lastPointerX = 0;
let lastPointerY = 0;

let isPresentationMode = false;
let isBookFlipRunning = false;

let singleModeTransitionEffect = "fade";


/* --------------------------------------------------
   Canvas transformation
-------------------------------------------------- */

/* --------------------------------------------------
   Save and restore viewer preferences
-------------------------------------------------- */

function getPreferencesKey() {
    if (!currentDocumentId) return null;

    return `figmaview-preferences-${currentDocumentId}`;
}


function saveViewerPreferences(immediate = false) {
    const key = getPreferencesKey();

    if (!key || isRestoringPreferences) return;

    if (preferenceSaveTimer) {
        clearTimeout(preferenceSaveTimer);
        preferenceSaveTimer = null;
    }

    const save = () => {
        try {
            const preferences = {
                scale: canvasScale,
                translateX: canvasTranslateX,
                translateY: canvasTranslateY,

                gridColumns: elements.gridColumns.value,

                sidebarCollapsed:
                    elements.workspaceBody.classList.contains(
                        "sidebar-collapsed"
                    ),

                transitionEffect: elements.transitionEffect.value,
                transitionDuration: elements.transitionDuration.value,
                transitionDirection: elements.transitionDirection.value,

                pageDisplayMode: elements.pageDisplayMode.value,
                singleModeTransitionEffect,
            };

            localStorage.setItem(
                key,
                JSON.stringify(preferences)
            );

        } catch (error) {
            console.warn("Unable to save viewer preferences:", error);
        }
    };

    if (immediate) {
        save();
    } else {
        preferenceSaveTimer = setTimeout(save, 200);
    }
}



function restoreViewerPreferences() {
    const key = getPreferencesKey();

    if (!key) return;

    let preferences;

    const validEffects = [
        "fade",
        "slide",
        "zoom",
        "wipe",
        "page-flip",
        "dissolve"
    ];

    const validDurations = [
        "0.3",
        "0.5",
        "0.8",
        "1.2"
    ];

    const validDirections = [
        "left",
        "right",
        "up",
        "down"
    ];

    try {
        const saved = localStorage.getItem(key);

        if (!saved) return;

        preferences = JSON.parse(saved);

    } catch (error) {
        console.warn("Unable to restore viewer preferences:", error);
        return;
    }

    isRestoringPreferences = true;

    try {
        // Restore grid columns.
        const columns = String(preferences.gridColumns);

        if (columns === "auto") {
            elements.gridColumns.value = "auto";
            elements.pagesGrid.style.gridTemplateColumns = "";

        } else if (/^(10|[1-9])$/.test(columns)) {
            elements.gridColumns.value = columns;

            elements.pagesGrid.style.gridTemplateColumns =
                `repeat(${columns}, minmax(0, 1fr))`;
        }

        // Restore sidebar visibility.
        const collapsed = preferences.sidebarCollapsed === true;

        elements.workspaceBody.classList.toggle(
            "sidebar-collapsed",
            collapsed
        );

        elements.toggleSidebar.textContent =
            collapsed ? "›" : "‹";

        elements.toggleSidebar.title =
            collapsed
                ? "Show page thumbnails"
                : "Hide page thumbnails";

        elements.toggleSidebar.setAttribute(
            "aria-label",
            elements.toggleSidebar.title
        );

        // Restore presentation transition settings.
        if (validEffects.includes(preferences.transitionEffect)) {
            elements.transitionEffect.value =
                preferences.transitionEffect;
        }

        if (
            validDurations.includes(
                String(preferences.transitionDuration)
            )
        ) {
            elements.transitionDuration.value =
                String(preferences.transitionDuration);
        }

        if (validDirections.includes(preferences.transitionDirection)) {
            elements.transitionDirection.value =
                preferences.transitionDirection;
        }

        // Restore zoom and canvas position.
        const scale = Number(preferences.scale);
        const translateX = Number(preferences.translateX);
        const translateY = Number(preferences.translateY);

        if (
            Number.isFinite(scale) &&
            scale >= MIN_ZOOM &&
            scale <= MAX_ZOOM &&
            Number.isFinite(translateX) &&
            Number.isFinite(translateY)
        ) {
            canvasScale = scale;
            canvasTranslateX = translateX;
            canvasTranslateY = translateY;
        }

    } finally {
        isRestoringPreferences = false;
    }

    // Restore page display mode.
    if (["single", "spread"].includes(preferences.pageDisplayMode)) {
        elements.pageDisplayMode.value =
            preferences.pageDisplayMode;
    }

    // Restore the effect used in single-page mode.
    if (
        validEffects.includes(preferences.singleModeTransitionEffect)
    ) {
        singleModeTransitionEffect =
            preferences.singleModeTransitionEffect;
    } else {
        singleModeTransitionEffect =
            validEffects.includes(preferences.transitionEffect)
                ? preferences.transitionEffect
                : "fade";
    }

    // Apply the restored display mode and its restrictions.
    updatePageDisplaySettings();

    updateCanvasTransform();
}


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
    saveViewerPreferences();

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
    saveViewerPreferences();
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
   Fullscreen mode
-------------------------------------------------- */

function updateFullscreenButton() {
    const isFullscreen = !!document.fullscreenElement;

    elements.fullscreenToggle.textContent =
        isFullscreen ? "⛶" : "⛶";

    elements.fullscreenToggle.title =
        isFullscreen ? "Exit fullscreen" : "Enter fullscreen";

    elements.fullscreenToggle.setAttribute(
        "aria-label",
        elements.fullscreenToggle.title
    );
}


elements.fullscreenToggle.addEventListener("click", async () => {
    try {
        if (!document.fullscreenElement) {
            await elements.workspaceBody.requestFullscreen();
        } else {
            await document.exitFullscreen();
        }
    } catch (error) {
        console.error("Fullscreen error:", error);
    }
});

document.addEventListener("fullscreenchange", () => {
    updateFullscreenButton();

    // Recalculate the canvas display after fullscreen changes.
    requestAnimationFrame(() => {
        updateCanvasTransform();
    });
});

updateFullscreenButton();




/* --------------------------------------------------
   Realistic page turning using StPageFlip
-------------------------------------------------- */

// StPageFlip handles the paper geometry, fold, shading and reverse side.
// Only the pages involved in the current turn are snapshotted from the
// existing PDF canvases. PDF.js does not render those pages again.
let pageFlipLibraryPromise = null;

function loadPageFlipLibrary() {
    if (window.St?.PageFlip) {
        return Promise.resolve(window.St.PageFlip);
    }

    if (pageFlipLibraryPromise) {
        return pageFlipLibraryPromise;
    }

    pageFlipLibraryPromise = new Promise((resolve, reject) => {
        const existingScript = document.querySelector(
            'script[data-figmaview-pageflip="true"]'
        );

        if (existingScript) {
            existingScript.addEventListener("load", () => {
                if (window.St?.PageFlip) {
                    resolve(window.St.PageFlip);
                } else {
                    reject(new Error("StPageFlip did not initialize."));
                }
            }, { once: true });

            existingScript.addEventListener("error", () => {
                reject(new Error("Unable to load the page-turning library."));
            }, { once: true });

            return;
        }

        const script = document.createElement("script");
        script.src =
            "https://cdn.jsdelivr.net/npm/page-flip@2.0.7/dist/js/page-flip.browser.js";
        script.async = true;
        script.dataset.figmaviewPageflip = "true";

        script.onload = () => {
            if (window.St?.PageFlip) {
                resolve(window.St.PageFlip);
            } else {
                reject(new Error("StPageFlip did not initialize."));
            }
        };

        script.onerror = () => {
            pageFlipLibraryPromise = null;
            reject(new Error("Unable to load StPageFlip from the CDN."));
        };

        document.head.appendChild(script);
    });

    return pageFlipLibraryPromise;
}


// Create a temporary, compressed snapshot from an already-rendered PDF canvas.
function createFlipSnapshot(sourceCanvas, maxWidth = 1400) {
    if (!sourceCanvas) {
        throw new Error("Page canvas is not available for page flip.");
    }

    const ratio = Math.min(1, maxWidth / sourceCanvas.width);
    const snapshot = document.createElement("canvas");

    snapshot.width = Math.max(1, Math.round(sourceCanvas.width * ratio));
    snapshot.height = Math.max(1, Math.round(sourceCanvas.height * ratio));

    const context = snapshot.getContext("2d", { alpha: false });

    if (!context) {
        throw new Error("Unable to create a page snapshot.");
    }

    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, snapshot.width, snapshot.height);
    context.drawImage(sourceCanvas, 0, 0, snapshot.width, snapshot.height);

    return snapshot;
}

// Return a cached JPEG snapshot or create it once.
function getFlipSnapshotUrl(pageNumber) {
    const pageData = pageElements.get(pageNumber);

    if (!pageData?.canvas) {
        throw new Error(
            `Page ${pageNumber} canvas is not available.`
        );
    }

    // Reuse an existing snapshot.
    if (pageData.flipSnapshotUrl) {
        pageData.flipSnapshotLastUsed = Date.now();

        return pageData.flipSnapshotUrl;
    }

    // Create a snapshot only the first time.
    const snapshot = createFlipSnapshot(pageData.canvas);

    let imageUrl;

    try {
        imageUrl = snapshot.toDataURL("image/jpeg", 0.90);
    } finally {
        snapshot.width = 0;
        snapshot.height = 0;
    }

    pageData.flipSnapshotUrl = imageUrl;
    pageData.flipSnapshotLastUsed = Date.now();

    // Keep the cache limited to the most recently used pages.
    const cachedPages = [];

    pageElements.forEach((data, number) => {
        if (data.flipSnapshotUrl) {
            cachedPages.push({
                pageNumber: number,
                lastUsed: data.flipSnapshotLastUsed
            });
        }
    });

    if (cachedPages.length > MAX_FLIP_SNAPSHOT_CACHE) {
        cachedPages.sort((a, b) => a.lastUsed - b.lastUsed);

        const removeCount =
            cachedPages.length - MAX_FLIP_SNAPSHOT_CACHE;

        for (let i = 0; i < removeCount; i++) {
            const oldPage = pageElements.get(
                cachedPages[i].pageNumber
            );

            if (oldPage) {
                oldPage.flipSnapshotUrl = null;
                oldPage.flipSnapshotLastUsed = 0;
            }
        }
    }

    console.log(
        `Page ${pageNumber} flip snapshot:`,
        pageData.flipSnapshotUrl ? "Cached" : "Created"
    );

    return imageUrl;
}


function createBlankFlipPage(width, height) {
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(width));
    canvas.height = Math.max(1, Math.round(height));

    const context = canvas.getContext("2d", { alpha: false });
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, canvas.width, canvas.height);

    return canvas;
}


// Ensure a page has its permanent main canvas before taking a snapshot.
async function ensurePageRenderedForFlip(pageNumber) {
    const pageData = pageElements.get(pageNumber);

    if (!pageData) {
        throw new Error(`Page ${pageNumber} does not exist.`);
    }

    if (pageData.rendered && pageData.canvas) {
        return;
    }

    const wasActive =
        pageData.element.classList.contains("presentation-active");

    const previousVisibility = pageData.element.style.visibility;

    pageData.element.classList.add("presentation-active");
    pageData.element.style.visibility = "hidden";

    try {
        // If another process is already rendering this page,
        // wait for that rendering operation to finish.
        if (pageData.rendering) {
            const startTime = Date.now();
            const timeout = 30000;

            while (pageData.rendering) {
                if (Date.now() - startTime > timeout) {
                    throw new Error(
                        `Page ${pageNumber} rendering timed out.`
                    );
                }

                await new Promise(resolve =>
                    setTimeout(resolve, 50)
                );
            }

        } else {
            await renderPage(pageNumber);
        }

        // Confirm that the actual canvas is ready.
        if (!pageData.rendered || !pageData.canvas) {
            throw new Error(
                `Page ${pageNumber} canvas is not ready.`
            );
        }

    } finally {
        pageData.element.style.visibility = previousVisibility;

        if (!wasActive) {
            pageData.element.classList.remove("presentation-active");
        }
    }
}


function getFlipPageNumbers(fromStart, targetStart, isNext) {
    if (!isTwoPageSpreadMode()) {
        return isNext
            ? [fromStart, targetStart]
            : [targetStart, fromStart];
    }

    // The cover is a single page. The next view is pages 2–3.
    if (fromStart === 1 && isNext) {
        return [1, 2, 3, 4];
    }

    // Returning from the first spread to the cover.
    if (targetStart === 1 && !isNext) {
        return [1, 2, 3, 4];
    }

    // Normal two-page spread: current pair and destination pair.
    return isNext
        ? [fromStart, fromStart + 1, targetStart, targetStart + 1]
        : [targetStart, targetStart + 1, fromStart, fromStart + 1];
}


function getFlipStartIndex(fromStart, targetStart, isNext) {
    if (!isTwoPageSpreadMode()) {
        return isNext ? 0 : 1;
    }

    if (fromStart === 1 && isNext) {
        return 0;
    }

    if (targetStart === 1 && !isNext) {
        return 1;
    }

    return isNext ? 0 : 2;
}


function getFlipHostBounds(fromStart, pageWidth, pageHeight) {
    const viewportRect =
        elements.canvasViewport.getBoundingClientRect();

    const firstData = pageElements.get(fromStart);
    const firstRect = firstData.element.getBoundingClientRect();

    const spreadMode = isTwoPageSpreadMode();
    const isCover = spreadMode && fromStart === 1;
    const bookWidth = spreadMode ? pageWidth * 2 : pageWidth;

    let centerX = firstRect.left + firstRect.width / 2;
    let top = firstRect.top;

    if (spreadMode && !isCover) {
        const secondData = pageElements.get(fromStart + 1);

        if (secondData) {
            const secondRect = secondData.element.getBoundingClientRect();
            centerX = (firstRect.left + secondRect.right) / 2;
            top = Math.min(firstRect.top, secondRect.top);
        }
    }

    return {
        left: centerX - bookWidth / 2 - viewportRect.left,
        top: top - viewportRect.top,
        width: bookWidth,
        height: pageHeight
    };
}


// Build the short-lived book from only the pages involved in this turn.
async function createPageFlipAnimation(
    fromStart,
    targetStart,
    isNext,
    pageNumbers
) {
    const PageFlip = await loadPageFlipLibrary();

    // Make sure every page involved in this turn is rendered before
    // checking the current page canvas or reading its dimensions.
    const uniquePageNumbers = [...new Set(
        pageNumbers.filter(number =>
            Number.isInteger(number) &&
            number >= 1 &&
            number <= pdf.numPages
        )
    )];

    await Promise.all(
        uniquePageNumbers.map(ensurePageRenderedForFlip)
    );

    const firstPageData = pageElements.get(fromStart);

    if (!firstPageData?.canvas) {
        throw new Error("The current page is not rendered.");
    }

    const pageWidth = firstPageData.element.getBoundingClientRect().width;
    const pageHeight = firstPageData.element.getBoundingClientRect().height;

    if (!pageWidth || !pageHeight) {
        throw new Error("The page dimensions are not available.");
    }

    const imageUrls = [];

    for (const pageNumber of pageNumbers) {
        if (pageNumber >= 1 && pageNumber <= pdf.numPages) {
            const pageData = pageElements.get(pageNumber);

            if (!pageData?.canvas) {
                throw new Error(`Page ${pageNumber} is not ready.`);
            }

            imageUrls.push(
                getFlipSnapshotUrl(pageNumber)
            );

        } else {
            const blank = createBlankFlipPage(
                firstPageData.canvas.width,
                firstPageData.canvas.height
            );

            imageUrls.push(blank.toDataURL("image/jpeg", 0.90));
            blank.width = 0;
            blank.height = 0;
        }
    }

    const bounds = getFlipHostBounds(fromStart, pageWidth, pageHeight);

    const host = document.createElement("div");
    host.className = "figmaview-pageflip-host";
    host.style.position = "absolute";
    host.style.left = `${bounds.left}px`;
    host.style.top = `${bounds.top}px`;
    host.style.width = `${bounds.width}px`;
    host.style.height = `${bounds.height}px`;
    host.style.zIndex = "100";
    host.style.overflow = "hidden";
    host.style.pointerEvents = "none";
    host.style.background = "#ffffff";
    host.style.boxShadow =
        "0 12px 32px rgba(0, 0, 0, 0.18), 0 3px 8px rgba(0, 0, 0, 0.10)";

    elements.canvasViewport.appendChild(host);

    const spreadMode = isTwoPageSpreadMode();
    const isCover = spreadMode && fromStart === 1;
    const duration = Math.max(
        250,
        Number(elements.transitionDuration.value) * 1000
    );

    const pageFlip = new PageFlip(host, {
        width: pageWidth,
        height: pageHeight,
        size: "fixed",
        startPage: getFlipStartIndex(fromStart, targetStart, isNext),
        drawShadow: true,
        flippingTime: duration,
        usePortrait: !spreadMode,
        startZIndex: 100,
        autoSize: false,
        maxShadowOpacity: 0.85,
        showCover: isCover || (spreadMode && targetStart === 1),
        mobileScrollSupport: false,
        clickEventForward: false,
        useMouseEvents: false,
        showPageCorners: false,
        disableFlipByClick: true
    });

    try {
        const initialized = new Promise((resolve, reject) => {
            const timeout = setTimeout(() => {
                reject(new Error("Page-turn animation did not initialize."));
            }, 5000);

            pageFlip.on("init", () => {
                clearTimeout(timeout);
                resolve();
            });
        });

        pageFlip.loadFromImages(imageUrls);
        await initialized;

        const finished = new Promise(resolve => {
            let settled = false;

            const finish = () => {
                if (settled) return;
                settled = true;
                resolve();
            };

            pageFlip.on("flip", finish);
            setTimeout(finish, duration + 500);
        });

        if (isNext) {
            pageFlip.flipNext("top");
        } else {
            pageFlip.flipPrev("top");
        }

        await finished;

    } finally {
        try {
            pageFlip.destroy();
        } catch (error) {
            console.warn("Unable to destroy temporary page flip:", error);
        }

        host.remove();
    }
}


// Navigate with a physical page-turn effect.
// The temporary flipbook uses snapshots of existing canvases only.
async function playBookPageFlip(targetPageNumber, scrollToPage) {
    if (isBookFlipRunning) return;

    if (
        targetPageNumber < 1 ||
        targetPageNumber > pdf.numPages
    ) {
        return;
    }

    targetPageNumber = getSpreadStart(targetPageNumber);

    if (targetPageNumber === selectedPageNumber) {
        return;
    }

    isBookFlipRunning = true;

    const fromStart = selectedPageNumber;
    const isNext = targetPageNumber > fromStart;
    const pageNumbers = getFlipPageNumbers(
        fromStart,
        targetPageNumber,
        isNext
    );

    try {
        await createPageFlipAnimation(
            fromStart,
            targetPageNumber,
            isNext,
            pageNumbers
        );

        selectPage(targetPageNumber, scrollToPage, true);

    } catch (error) {
        console.error("Physical page-turn animation failed:", error);

        // Do not block reading if the CDN or animation is unavailable.
        selectPage(targetPageNumber, scrollToPage, true);

    } finally {
        isBookFlipRunning = false;
    }
}

/* --------------------------------------------------
   Single-page and two-page spread settings
-------------------------------------------------- */

function isTwoPageSpreadMode() {
    return elements.pageDisplayMode.value === "spread";
}


// Page 1 is the cover.
// Subsequent pages are paired: 2–3, 4–5, 6–7...
function getSpreadStart(pageNumber) {
    if (!isTwoPageSpreadMode() || pageNumber === 1) {
        return pageNumber;
    }

    return pageNumber % 2 === 0
        ? pageNumber
        : pageNumber - 1;
}


function getSpreadEnd(startPage) {
    if (!isTwoPageSpreadMode() || startPage === 1) {
        return startPage;
    }

    return Math.min(startPage + 1, pdf.numPages);
}


function getNextPageNumber() {
    if (!isTwoPageSpreadMode()) {
        return selectedPageNumber + 1;
    }

    if (selectedPageNumber === 1) {
        return Math.min(2, pdf.numPages);
    }

    return selectedPageNumber + 2;
}


function getPreviousPageNumber() {
    if (!isTwoPageSpreadMode()) {
        return selectedPageNumber - 1;
    }

    if (selectedPageNumber <= 2) {
        return 1;
    }

    return selectedPageNumber - 2;
}


// Enable or disable the appropriate transition controls.
function updatePageDisplaySettings() {
    const spreadMode = isTwoPageSpreadMode();

    elements.workspaceBody.classList.toggle(
        "two-page-spread",
        spreadMode
    );

    const options =
        elements.transitionEffect.querySelectorAll("option");

    options.forEach(option => {
        option.disabled =
            spreadMode && option.value !== "page-flip";
    });

    if (spreadMode) {
        if (elements.transitionEffect.value !== "page-flip") {
            singleModeTransitionEffect =
                elements.transitionEffect.value;
        }

        elements.transitionEffect.value = "page-flip";

    } else {
        elements.transitionEffect.value =
            singleModeTransitionEffect;
    }

    updateTransitionDirectionVisibility();

    if (pdf) {
        selectPage(selectedPageNumber, false);
    }

    saveViewerPreferences();
}


// Direction is automatic for the realistic page-curl animation.
function updateTransitionDirectionVisibility() {
    const hideDirection =
        isTwoPageSpreadMode() ||
        elements.transitionEffect.value === "page-flip";

    elements.transitionDirectionGroup.hidden = hideDirection;
}


// Listen for display mode changes.
elements.pageDisplayMode.addEventListener("change", () => {
    updatePageDisplaySettings();
});

/* --------------------------------------------------
   Presentation mode and transitions
-------------------------------------------------- */

function updatePresentationButton() {
    elements.presentationToggle.textContent =
        isPresentationMode ? "▣" : "▶";

    elements.presentationToggle.title =
        isPresentationMode
            ? "Exit presentation mode"
            : "Enter presentation mode";

    elements.presentationToggle.setAttribute(
        "aria-label",
        elements.presentationToggle.title
    );
}


/* Apply the selected transition to a page. */


function applyPresentationTransition(pageElement, navigationDirection = null) {
    const effect = elements.transitionEffect.value;
    const duration = elements.transitionDuration.value;

    // For Page Flip, use the navigation direction.
    // For other effects, keep the saved direction setting.
    const direction =
        effect === "page-flip" && navigationDirection
            ? navigationDirection
            : elements.transitionDirection.value;

    const effectClasses = [
        "effect-fade",
        "effect-slide",
        "effect-zoom",
        "effect-wipe",
        "effect-page-flip",
        "effect-dissolve"
    ];

    const directionClasses = [
        "direction-left",
        "direction-right",
        "direction-up",
        "direction-down"
    ];

    pageElement.classList.remove(
        ...effectClasses,
        ...directionClasses
    );

    pageElement.classList.add("presentation-active");

    pageElement.style.setProperty(
        "--presentation-duration",
        `${duration}s`
    );

    pageElement.classList.add(`effect-${effect}`);

    pageElement.classList.add(`direction-${direction}`);

    // Restart the animation.
    void pageElement.offsetWidth;
}



/* Enter or exit Presentation Mode. */

function togglePresentationMode() {
    isPresentationMode = !isPresentationMode;

    elements.workspaceBody.classList.toggle(
        "presentation-mode",
        isPresentationMode
    );

    updatePresentationButton();

    // Keep the currently selected page.
    selectPage(selectedPageNumber, false);

    requestAnimationFrame(() => {
        if (isPresentationMode) {
            // Fit the complete PDF page inside the viewport.
            fitCanvas("all");
        } else {
            // Refresh the normal grid layout.
            updateCanvasTransform();
        }
    });
}



/* Presentation Mode button. */

elements.presentationToggle.addEventListener(
    "click",
    togglePresentationMode
);


/* Transition settings panel. */

elements.transitionSettingsToggle.addEventListener(
    "click",
    () => {
        elements.transitionSettingsPanel.hidden =
            !elements.transitionSettingsPanel.hidden;
    }
);


/* Close the settings panel when clicking outside it. */

document.addEventListener("click", (event) => {
    const clickedInsideSettings =
        elements.transitionSettingsPanel.contains(event.target) ||
        elements.transitionSettingsToggle.contains(event.target);

    if (!clickedInsideSettings) {
        elements.transitionSettingsPanel.hidden = true;
    }
});


/* Save changes whenever a transition setting changes. */

[
    elements.transitionEffect,
    elements.transitionDuration,
    elements.transitionDirection
].forEach(control => {
    control.addEventListener("change", () => {

        if (
            control === elements.transitionEffect &&
            !isTwoPageSpreadMode()
        ) {
            singleModeTransitionEffect =
                elements.transitionEffect.value;
        }

        updateTransitionDirectionVisibility();

        saveViewerPreferences();
    });
});


/* Preview the selected transition. */

elements.previewTransition.addEventListener("click", () => {
    if (!pdf || !pageElements.has(selectedPageNumber)) {
        return;
    }

    if (!isPresentationMode) {
        togglePresentationMode();
    }

    elements.transitionSettingsPanel.hidden = true;

    if (elements.transitionEffect.value === "page-flip") {
        const nextPage = getNextPageNumber();

        const targetPage = nextPage <= pdf.numPages
            ? nextPage
            : getPreviousPageNumber();

        if (targetPage >= 1 && targetPage <= pdf.numPages) {
            playBookPageFlip(targetPage, false);
        }

        return;
    }

    const endPage = getSpreadEnd(selectedPageNumber);

    for (
        let number = selectedPageNumber;
        number <= endPage;
        number++
    ) {
        const pageData = pageElements.get(number);

        if (pageData) {
            applyPresentationTransition(pageData.element);
        }
    }
});


updatePresentationButton();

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
    saveViewerPreferences();
});

elements.resetZoom.addEventListener("click", resetCanvasZoom);


/* --------------------------------------------------
   Page navigation events
-------------------------------------------------- */

elements.prevPage.addEventListener("click", () => {
    goToPage(getPreviousPageNumber());
});

elements.nextPage.addEventListener("click", () => {
    goToPage(getNextPageNumber());
});

elements.currentPageInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
        event.preventDefault();
        goToPage(elements.currentPageInput.value);
        elements.currentPageInput.blur();
    }
});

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

    saveViewerPreferences();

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

window.addEventListener("pagehide", () => {
    saveViewerPreferences(true);
});


/* --------------------------------------------------
   Start canvas movement
   Left mouse, middle mouse, or Space + drag
-------------------------------------------------- */

elements.canvasViewport.addEventListener(
    "pointerdown",
    (event) => {
        // When native PDF text selection is enabled, allow the browser to
        // handle left-clicks and drag gestures inside the text layer.
        // Otherwise the canvas pan handler's preventDefault() blocks selection.
        const selectionLayer = event.target.closest(
            ".pdf-text-layer.selection-enabled"
        );

        // OCR words are selectable DOM text. Do not let canvas panning
        // prevent the browser's normal click-and-drag text selection.
        const ocrWord = event.target.closest(
            ".ocr-text-layer .ocr-word"
        );

        if (event.button === 0 && (selectionLayer || ocrWord)) {
            return;
        }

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
        saveViewerPreferences();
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
    pdfjsLib = await import(PDFJS_URL);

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

        currentDocumentId = documentId;

        if (!documentId) {
            throw new Error("Document ID is missing from the URL.");
        }

        if (!window.UploadedPdfDB) {
            throw new Error("Uploaded PDF storage is unavailable.");
        }

        // First check whether this is a locally uploaded PDF.
        const uploadedRecord =
            await window.UploadedPdfDB.getUploadedPdf(documentId);

        let documentData;
        const isUploadedPdf = Boolean(uploadedRecord);

        if (isUploadedPdf) {
            // Uploaded PDFs do not need a catalog entry or password check.
            documentData = {
                id: uploadedRecord.id,
                title: uploadedRecord.name,
                category: "Uploaded PDF",
                type: "pdf",
                preview: true
            };

            console.log("Opening locally uploaded PDF:", uploadedRecord.name);

        } else {
            // Existing catalog document process.
            if (!window.DocumentAccess) {
                throw new Error("Document access system is unavailable.");
            }

            documentData =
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
        }

        if (elements.documentTitle) {
            elements.documentTitle.textContent = documentData.title;
        }

        if (elements.documentMeta) {
            elements.documentMeta.textContent =
                documentData.category || "PDF Document";
        }

        const pdfjsLib = await initializePDFJS();

        if (elements.renderStatus) {
            elements.renderStatus.textContent = "Opening PDF...";
        }

        let loadingTask;

        if (isUploadedPdf) {
            // Read a fresh ArrayBuffer for PDF.js.
            const pdfData = new Uint8Array(
                await uploadedRecord.blob.arrayBuffer()
            );

            loadingTask = pdfjsLib.getDocument({
                data: pdfData
            });

        } else {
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

            loadingTask = pdfjsLib.getDocument({
                url: fileUrl
            });
        }

        pdf = await loadingTask.promise;

        if (elements.pageCount) {
            elements.pageCount.textContent = `${pdf.numPages} pages`;
            elements.totalPages.textContent = `/ ${pdf.numPages}`;
            elements.currentPageInput.max = pdf.numPages;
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
            textLayer: null,
            flipSnapshotUrl: null,
            flipSnapshotLastUsed: 0,
            ocrTextLayer: null,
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

    // Restore saved preferences after the grid has been created.
    requestAnimationFrame(() => {
        restoreViewerPreferences();
    });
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
   Page navigation controls
-------------------------------------------------- */

function updatePageNavigationControls() {
    if (!pdf) return;

    const spreadEnd = getSpreadEnd(selectedPageNumber);

    elements.currentPageInput.value = selectedPageNumber;
    elements.currentPageInput.max = pdf.numPages;

    elements.totalPages.textContent = `/ ${pdf.numPages}`;

    elements.prevPage.disabled = selectedPageNumber <= 1;

    elements.nextPage.disabled = spreadEnd >= pdf.numPages;
}


function goToPage(pageNumber) {
    if (!pdf) return;

    const requestedPage = Number(pageNumber);

    if (
        !Number.isInteger(requestedPage) ||
        requestedPage < 1 ||
        requestedPage > pdf.numPages
    ) {
        elements.currentPageInput.value = selectedPageNumber;
        return;
    }

    // If the user enters page 3, open spread 2–3.
    const targetPage = getSpreadStart(requestedPage);

    selectPage(targetPage, true);
}

/* --------------------------------------------------
   Select a page
-------------------------------------------------- */

function selectPage(
    pageNumber,
    scrollToPage = false,
    skipBookFlip = false
) {
    if (!pdf) return;

    // Always select the first page of the requested spread.
    pageNumber = getSpreadStart(Number(pageNumber));

    const pageData = pageElements.get(pageNumber);

    if (!pageData) return;

    // Use the realistic page curl for presentation navigation.
    if (
        !skipBookFlip &&
        isPresentationMode &&
        elements.transitionEffect.value === "page-flip" &&
        pageNumber !== selectedPageNumber
    ) {
        playBookPageFlip(pageNumber, scrollToPage);
        return;
    }

    const previousPageNumber = selectedPageNumber;

    const navigationDirection =
        pageNumber > previousPageNumber
            ? "right"
            : pageNumber < previousPageNumber
                ? "left"
                : null;

    selectedPageNumber = pageNumber;

    const spreadEnd = getSpreadEnd(pageNumber);

    const activePages = [];

    for (
        let number = pageNumber;
        number <= spreadEnd;
        number++
    ) {
        activePages.push(number);
    }

    // Update the layout for cover pages and incomplete final spreads.
    elements.pagesGrid.classList.toggle(
        "single-spread-page",
        activePages.length === 1
    );

    updatePageNavigationControls();

    // Clear old presentation classes.
    pageElements.forEach((data, number) => {
        const isActive = activePages.includes(number);

        data.thumbnailItem.classList.toggle(
            "selected",
            isActive
        );

        data.element.classList.remove(
            "presentation-active",
            "effect-fade",
            "effect-slide",
            "effect-zoom",
            "effect-wipe",
            "effect-page-flip",
            "effect-dissolve",
            "direction-left",
            "direction-right",
            "direction-up",
            "direction-down",
            "book-flip-static"
        );
    });

    // Apply the presentation transition to all active pages.
    if (isPresentationMode) {
        activePages.forEach(number => {
            const activeData = pageElements.get(number);

            if (!activeData) return;

            if (
                skipBookFlip &&
                elements.transitionEffect.value === "page-flip"
            ) {
                activeData.element.classList.add(
                    "presentation-active",
                    "book-flip-static"
                );

            } else {
                applyPresentationTransition(
                    activeData.element,
                    navigationDirection
                );
            }
        });
    }

    // Keep the selected thumbnail visible.
    const listRect =
        elements.thumbnailList.getBoundingClientRect();

    const itemRect =
        pageData.thumbnailItem.getBoundingClientRect();

    if (itemRect.top < listRect.top) {
        elements.thumbnailList.scrollTop +=
            itemRect.top - listRect.top;

    } else if (itemRect.bottom > listRect.bottom) {
        elements.thumbnailList.scrollTop +=
            itemRect.bottom - listRect.bottom;
    }

    // Centre the selected page or spread without changing zoom.
    
    // Centre the complete selected page or spread without changing zoom.
    if (scrollToPage) {
        const canvasRect =
            elements.canvasViewport.getBoundingClientRect();

        // Get the positions of all active pages.
        const activeRects = activePages
            .map(number => {
                const data = pageElements.get(number);

                return data
                    ? data.element.getBoundingClientRect()
                    : null;
            })
            .filter(Boolean);

        if (activeRects.length) {
            // Calculate the complete spread boundaries.
            const spreadLeft = Math.min(
                ...activeRects.map(rect => rect.left)
            );

            const spreadRight = Math.max(
                ...activeRects.map(rect => rect.right)
            );

            const spreadTop = Math.min(
                ...activeRects.map(rect => rect.top)
            );

            const spreadBottom = Math.max(
                ...activeRects.map(rect => rect.bottom)
            );

            // Calculate the spread centre.
            const spreadCenterX =
                (spreadLeft + spreadRight) / 2;

            const spreadCenterY =
                (spreadTop + spreadBottom) / 2;

            // Calculate the viewport centre.
            const canvasCenterX =
                canvasRect.left + canvasRect.width / 2;

            const canvasCenterY =
                canvasRect.top + canvasRect.height / 2;

            // Move the entire spread to the viewport centre.
            canvasTranslateX +=
                canvasCenterX - spreadCenterX;

            canvasTranslateY +=
                canvasCenterY - spreadCenterY;

            updateCanvasTransform();
        }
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

        // Native PDF text layer: independent of OCR.
        try {
            const textContent = await page.getTextContent();

            // Use the displayed page scale, not the high-resolution canvas scale.
            const textDisplayScale =
                pageData.element.clientWidth / baseViewport.width;

            const textViewport = page.getViewport({
                scale: textDisplayScale
            });

            // Required by PDF.js 6.x text-layer CSS.
            pageData.element.style.setProperty(
                "--total-scale-factor",
                String(textDisplayScale)
            );

            pageData.element.style.setProperty(
                "--scale-round-x",
                "1px"
            );

            pageData.element.style.setProperty(
                "--scale-round-y",
                "1px"
            );

            const textLayer = document.createElement("div");
            textLayer.className = "textLayer pdf-text-layer";

            textLayer.style.width = `${textViewport.width}px`;
            textLayer.style.height = `${textViewport.height}px`;

            const textTask = new pdfjsLib.TextLayer({
                textContentSource: textContent,
                container: textLayer,
                viewport: textViewport
            });

            await textTask.render();

            // Keep explicit dimensions after PDF.js rendering.
            textLayer.style.width = `${textViewport.width}px`;
            textLayer.style.height = `${textViewport.height}px`;

            pageData.element.appendChild(textLayer);
            pageData.textLayer = textLayer;

            textLayer.classList.toggle(
                "selection-enabled",
                textSelectionEnabled
            );

        } catch (textError) {
            console.warn(
                `Native text layer unavailable on page ${pageNumber}:`,
                textError
            );
        }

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






function setupKeyboardShortcuts() {
    const PAN_STEP = 60;

    document.addEventListener("keydown", (event) => {
        const target = event.target;

        // Ignore shortcuts while typing in form fields.
        if (
            target instanceof HTMLInputElement ||
            target instanceof HTMLTextAreaElement ||
            target instanceof HTMLSelectElement ||
            target.isContentEditable
        ) {
            return;
        }

        // Do not interfere with browser shortcuts.
        if (event.ctrlKey || event.altKey || event.metaKey) {
            return;
        }

        switch (event.key) {

            // Previous page
            case "ArrowLeft":
                event.preventDefault();
                goToPage(getPreviousPageNumber());
                break;

            case "ArrowRight":
                event.preventDefault();
                goToPage(getNextPageNumber());
                break;

            // Zoom in
            case "+":
            case "=":
                event.preventDefault();
                zoomAtViewportCenter(canvasScale * ZOOM_STEP);
                break;

            // Zoom out
            case "-":
            case "_":
                event.preventDefault();
                zoomAtViewportCenter(canvasScale / ZOOM_STEP);
                break;

            // Reset zoom
            case "0":
                event.preventDefault();
                resetCanvasZoom();
                break;

            // Fit all pages: Shift + F
            case "f":
            case "F":
                if (event.shiftKey) {
                    event.preventDefault();
                    fitCanvas("all");
                }
                break;

            // Fit width: Shift + W
            // Move canvas up: W
            case "w":
            case "W":
                event.preventDefault();

                if (event.shiftKey) {
                    fitCanvas("width");
                } else {
                    canvasTranslateY += PAN_STEP;
                    updateCanvasTransform();
                    saveViewerPreferences();
                }
                break;

            // Move canvas left
            case "a":
            case "A":
                event.preventDefault();
                canvasTranslateX += PAN_STEP;
                updateCanvasTransform();
                saveViewerPreferences();
                break;

            // Move canvas down
            case "s":
            case "S":
                event.preventDefault();
                canvasTranslateY -= PAN_STEP;
                updateCanvasTransform();
                saveViewerPreferences();
                break;

            // Move canvas right
            case "d":
            case "D":
                event.preventDefault();
                canvasTranslateX -= PAN_STEP;
                updateCanvasTransform();
                saveViewerPreferences();
                break;
            case "Escape":
                if (isPresentationMode) {
                    event.preventDefault();
                    togglePresentationMode();
                }
                break;
        }
    });
}





/* --------------------------------------------------
   Start application
-------------------------------------------------- */
updateCanvasTransform();

/* --------------------------------------------------
   NATIVE PDF TEXT SELECTION (separate from OCR)
-------------------------------------------------- */

function setTextSelectionEnabled(enabled) {
    textSelectionEnabled = Boolean(enabled);

    // Re-enable browser text selection inside the viewport.
    // The normal canvas mode uses user-select:none for drag-to-pan.
    elements.canvasViewport.classList.toggle(
        "text-selection-active",
        textSelectionEnabled
    );

    document.querySelectorAll(".pdf-text-layer").forEach(layer => {
        layer.classList.toggle("selection-enabled", textSelectionEnabled);
    });

    if (elements.textSelectionToggle) {
        elements.textSelectionToggle.classList.toggle("active", textSelectionEnabled);
        elements.textSelectionToggle.setAttribute("aria-pressed", String(textSelectionEnabled));
        elements.textSelectionToggle.textContent = textSelectionEnabled
            ? "Text Selection: On"
            : "Text Selection: Off";
    }
}

if (elements.textSelectionToggle) {
    elements.textSelectionToggle.addEventListener("click", () => {
        setTextSelectionEnabled(!textSelectionEnabled);
    });
}

/* --------------------------------------------------
   OCR STORAGE (separate IndexedDB store)
-------------------------------------------------- */

function openOcrDatabase() {
    if (ocrDatabasePromise) return ocrDatabasePromise;

    ocrDatabasePromise = new Promise((resolve, reject) => {
        const request = indexedDB.open(OCR_DB_NAME, OCR_DB_VERSION);
        request.onupgradeneeded = () => {
            const db = request.result;
            if (!db.objectStoreNames.contains(OCR_STORE_NAME)) {
                db.createObjectStore(OCR_STORE_NAME, { keyPath: "id" });
            }
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });

    return ocrDatabasePromise;
}

function getOcrRecordId(pageNumber) {
    return `${currentDocumentId}:${pageNumber}`;
}



/* =========================================
   DOCUMENT SEARCH
   Searches native PDF text and saved OCR text.
========================================= */

function normalizeSearchText(value) {
    return String(value || "")
        .toLowerCase()
        .replace(/\s+/g, " ")
        .trim();
}

function createSearchSnippet(text, query) {
    const normalizedText = String(text || "").replace(/\s+/g, " ").trim();
    const lowerText = normalizedText.toLowerCase();
    const position = lowerText.indexOf(query.toLowerCase());

    if (position === -1) {
        return normalizedText.slice(0, 140);
    }

    const start = Math.max(0, position - 65);
    const end = Math.min(normalizedText.length, position + query.length + 75);

    return (
        (start > 0 ? "..." : "") +
        normalizedText.slice(start, end) +
        (end < normalizedText.length ? "..." : "")
    );
}

function countSearchMatches(text, query) {
    const source = normalizeSearchText(text);
    const search = normalizeSearchText(query);

    if (!source || !search) return 0;

    let count = 0;
    let position = 0;

    while ((position = source.indexOf(search, position)) !== -1) {
        count++;
        position += search.length;
    }

    return count;
}

async function getNativePdfText(pageNumber) {
    const page = await pdf.getPage(pageNumber);
    const textContent = await page.getTextContent();

    return (textContent.items || [])
        .filter(item => typeof item.str === "string")
        .map(item => item.str)
        .join(" ")
        .replace(/\s+/g, " ")
        .trim();
}

async function searchDocument(query) {
    const search = String(query || "").trim();

    if (!search) {
        documentSearchResults = [];
        activeSearchQuery = "";
        activeSearchResultIndex = -1;

        renderDocumentSearchResults();

        elements.documentSearchStatus.textContent =
            "Enter text to search this document.";

        return;
    }

    if (!pdf) {
        elements.documentSearchStatus.textContent =
            "The PDF document is not ready.";

        return;
    }

    activeSearchQuery = search;
    activeSearchResultIndex = -1;

    documentSearchResults = [];

    elements.documentSearchResults.replaceChildren();

    elements.documentSearchStatus.textContent =
        "Searching PDF and OCR text...";

    if (elements.documentSearchButton) {
        elements.documentSearchButton.disabled = true;
    }

    try {
        for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
            const nativeText = await getNativePdfText(pageNumber);

            // Read any OCR text already saved for this page.
            const ocrRecord = await getOcrRecord(pageNumber);
            const ocrText = ocrRecord?.text || "";

            const nativeMatches = countSearchMatches(nativeText, search);
            const ocrMatches = countSearchMatches(ocrText, search);

            if (nativeMatches > 0 || ocrMatches > 0) {
                const sources = [];

                if (nativeMatches > 0) sources.push("PDF text");
                if (ocrMatches > 0) sources.push("OCR");

                const snippetSource =
                    nativeMatches > 0 ? nativeText : ocrText;

                documentSearchResults.push({
                    pageNumber,
                    nativeMatches,
                    ocrMatches,
                    sources,
                    snippet: createSearchSnippet(snippetSource, search)
                });
            }
        }

        renderDocumentSearchResults();

        const totalMatches = documentSearchResults.reduce(
            (total, result) =>
                total + result.nativeMatches + result.ocrMatches,
            0
        );

        elements.documentSearchStatus.textContent =
            documentSearchResults.length
                ? `${totalMatches} match(es) found on ${documentSearchResults.length} page(s).`
                : `No results found for "${search}".`;

    } catch (error) {
        console.error("Document search failed:", error);

        elements.documentSearchStatus.textContent =
            "Search failed. Please try again.";

    } finally {
        if (elements.documentSearchButton) {
            elements.documentSearchButton.disabled = false;
        }
    }
}

function renderDocumentSearchResults() {
    if (!elements.documentSearchResults) return;

    elements.documentSearchResults.replaceChildren();

    documentSearchResults.forEach((result, index) => {
        const button = document.createElement("button");

        button.type = "button";
        button.className = "document-search-result";
        button.dataset.resultIndex = String(index);

        const pageLabel = document.createElement("span");
        pageLabel.className = "document-search-result-page";
        pageLabel.textContent =
            `Page ${result.pageNumber} · ${result.sources.join(" + ")}`;

        const snippet = document.createElement("span");
        snippet.className = "document-search-result-snippet";
        snippet.textContent = result.snippet;

        button.append(pageLabel, snippet);

        button.addEventListener("click", () => {
            openDocumentSearchResult(index);
        });

        elements.documentSearchResults.appendChild(button);
    });
}


function clearDocumentSearchHighlights() {
    document.querySelectorAll(
        ".pdf-text-layer .search-hit, " +
        ".ocr-text-layer .ocr-word.search-hit, " +
        ".search-hit-active"
    ).forEach(element => {
        element.classList.remove("search-hit", "search-hit-active");
    });
}

function highlightSearchMatches(pageNumber, query) {
    const pageData = pageElements.get(pageNumber);

    if (!pageData) return;

    const words = normalizeSearchText(query)
        .split(" ")
        .filter(Boolean);

    // Highlight matching native PDF text spans.
    if (pageData.textLayer) {
        const spans = pageData.textLayer.querySelectorAll("span");

        spans.forEach(span => {
            const spanText = normalizeSearchText(span.textContent);

            if (words.some(word => spanText.includes(word))) {
                span.classList.add("search-hit");
            }
        });
    }

    // Highlight matching OCR words.
    if (pageData.ocrTextLayer) {
        const ocrWords =
            pageData.ocrTextLayer.querySelectorAll(".ocr-word");

        ocrWords.forEach(wordElement => {
            const wordText = normalizeSearchText(wordElement.textContent);

            if (words.some(word => wordText.includes(word))) {
                wordElement.classList.add("search-hit");
            }
        });
    }
}

async function openDocumentSearchResult(index) {
    const result = documentSearchResults[index];

    if (!result) return;

    activeSearchResultIndex = index;

    clearDocumentSearchHighlights();

    // Use the viewer's existing page navigation.
    goToPage(result.pageNumber);

    try {
        // Make sure the selected page's native text layer is available.
        await renderPage(result.pageNumber);

        // Restore the saved OCR overlay if OCR exists for this page.
        const ocrRecord = await getOcrRecord(result.pageNumber);

        if (ocrRecord) {
            renderOcrTextLayer(result.pageNumber, ocrRecord);
        }

        highlightSearchMatches(
            result.pageNumber,
            activeSearchQuery
        );

        const pageData = pageElements.get(result.pageNumber);

        if (pageData) {
            pageData.element.scrollIntoView({
                behavior: "smooth",
                block: "center"
            });
        }

        const resultButtons =
            elements.documentSearchResults.querySelectorAll(
                ".document-search-result"
            );

        resultButtons.forEach((button, buttonIndex) => {
            button.classList.toggle(
                "search-result-active",
                buttonIndex === index
            );
        });

    } catch (error) {
        console.error("Unable to open search result:", error);
    }
}

function clearDocumentSearch() {
    activeSearchQuery = "";
    activeSearchResultIndex = -1;
    documentSearchResults = [];

    clearDocumentSearchHighlights();

    if (elements.documentSearchInput) {
        elements.documentSearchInput.value = "";
    }

    if (elements.documentSearchResults) {
        elements.documentSearchResults.replaceChildren();
    }

    if (elements.documentSearchStatus) {
        elements.documentSearchStatus.textContent =
            "Search native PDF text and saved OCR text.";
    }
}

function setupDocumentSearch() {
    if (!elements.documentSearchForm) return;

    elements.documentSearchForm.addEventListener("submit", event => {
        event.preventDefault();
        searchDocument(elements.documentSearchInput.value);
    });

    elements.documentSearchClear?.addEventListener(
        "click",
        clearDocumentSearch
    );
}


async function getOcrRecord(pageNumber) {
    const db = await openOcrDatabase();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(OCR_STORE_NAME, "readonly");
        const request = tx.objectStore(OCR_STORE_NAME).get(getOcrRecordId(pageNumber));
        request.onsuccess = () => resolve(request.result || null);
        request.onerror = () => reject(request.error);
    });
}

async function saveOcrRecord(
    pageNumber,
    text,
    words = [],
    sourceWidth = 0,
    sourceHeight = 0
) {
    const db = await openOcrDatabase();

    return new Promise((resolve, reject) => {
        const tx = db.transaction(OCR_STORE_NAME, "readwrite");

        tx.objectStore(OCR_STORE_NAME).put({
            id: getOcrRecordId(pageNumber),
            documentId: currentDocumentId,
            pageNumber,
            text,
            words,
            sourceWidth,
            sourceHeight,
            updatedAt: Date.now()
        });

        tx.oncomplete = () => resolve(true);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
    });
}

async function deleteOcrRecord(pageNumber) {
    const db = await openOcrDatabase();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(OCR_STORE_NAME, "readwrite");
        tx.objectStore(OCR_STORE_NAME).delete(getOcrRecordId(pageNumber));
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => reject(tx.error);
    });
}

async function deleteAllOcrRecords() {
    const db = await openOcrDatabase();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(OCR_STORE_NAME, "readwrite");
        const store = tx.objectStore(OCR_STORE_NAME);
        const request = store.openCursor();
        request.onsuccess = () => {
            const cursor = request.result;
            if (!cursor) return;
            if (cursor.value.documentId === currentDocumentId) cursor.delete();
            cursor.continue();
        };
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => reject(tx.error);
    });
}

function setOcrBusy(busy) {
    ocrBusy = busy;
    [elements.ocrCurrentPage, elements.ocrAllPages,
        elements.ocrClearPage, elements.ocrClearAll].forEach(button => {
        if (button) button.disabled = busy;
    });
}

function setOcrStatus(message) {
    if (elements.ocrStatus) elements.ocrStatus.textContent = message;
}

async function getCanvasForOcr(pageNumber) {
    const existing = pageElements.get(pageNumber);
    if (existing?.canvas) return existing.canvas;

    const page = await pdf.getPage(pageNumber);
    const viewport = page.getViewport({ scale: 2.5 });
    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    const context = canvas.getContext("2d", { alpha: false });
    await page.render({ canvasContext: context, viewport }).promise;
    return canvas;
}

async function ensureOcrWorker() {
    if (ocrWorker) return ocrWorker;
    setOcrStatus("Loading OCR engine (first use may take a moment)...");
    const { createWorker } = await import("https://cdn.jsdelivr.net/npm/tesseract.js@6/+esm");
    ocrWorker = await createWorker("eng");
    await ocrWorker.setParameters({
        tessedit_pageseg_mode: "3",
        preserve_interword_spaces: "1"
    });
    return ocrWorker;
}

function renderOcrTextLayer(pageNumber, record) {
    const pageData = pageElements.get(pageNumber);

    if (!pageData) return;

    // Remove any previous OCR overlay before rebuilding it.
    pageData.ocrTextLayer?.remove();
    pageData.ocrTextLayer = null;

    if (!record?.words?.length ||
        !record.sourceWidth ||
        !record.sourceHeight) {
        return;
    }

    const page = pageData.element;
    const pageRect = page.getBoundingClientRect();

    if (!pageRect.width || !pageRect.height) return;

    const overlay = document.createElement("div");
    overlay.className = "ocr-text-layer";
    overlay.setAttribute("aria-label", `OCR text for page ${pageNumber}`);

    const pageWidth = page.clientWidth;
    const pageHeight = page.clientHeight;
    const scaleY = pageHeight / record.sourceHeight;

    // Keep every recognised OCR word in the overlay.
    // A scanned PDF can still contain an incomplete or hidden native PDF.js
    // text layer. Filtering OCR words by geometric overlap with that layer
    // can incorrectly remove valid words from the selectable OCR text.
    record.words.forEach((word, index) => {
        if (!word.text || !word.bbox) return;

        const { x0, y0, x1, y1 } = word.bbox;

        if (![x0, y0, x1, y1].every(Number.isFinite)) return;

        const width = x1 - x0;
        const height = y1 - y0;

        if (width <= 0 || height <= 0) return;

        const span = document.createElement("span");
        span.className = "ocr-word";
        span.textContent = word.text + " ";

        span.style.left = `${(x0 / record.sourceWidth) * 100}%`;
        span.style.top = `${(y0 / record.sourceHeight) * 100}%`;
        span.style.width = `${(width / record.sourceWidth) * 100}%`;
        span.style.height = `${(height / record.sourceHeight) * 100}%`;
        span.style.fontSize = `${Math.max(8, height * scaleY * 0.85)}px`;
        span.dataset.wordIndex = String(index);

        overlay.appendChild(span);
    });

    page.appendChild(overlay);
    pageData.ocrTextLayer = overlay;
}

async function recognisePage(pageNumber) {
    const existing = await getOcrRecord(pageNumber);

    // Reuse OCR only when its word coordinates are available.
    if (existing?.text && existing.words?.length) {
        renderOcrTextLayer(pageNumber, existing);
        return existing.text;
    }

    setOcrStatus(`Recognising page ${pageNumber}...`);

    const canvas = await getCanvasForOcr(pageNumber);
    const worker = await ensureOcrWorker();

    
    const result = await worker.recognize(canvas, {}, { blocks: true });

    const text = String(result?.data?.text || "").trim();

    // Extract individual words and their bounding boxes from Tesseract.js v6.
    const ocrWords = (result?.data?.blocks || []).flatMap(block =>
        (block.paragraphs || []).flatMap(paragraph =>
            (paragraph.lines || []).flatMap(line => line.words || [])
        )
    );

    const words = ocrWords
        .filter(word => word?.text && word?.bbox)
        .map(word => ({
            text: word.text,
            bbox: {
                x0: word.bbox.x0,
                y0: word.bbox.y0,
                x1: word.bbox.x1,
                y1: word.bbox.y1
            },
            confidence: word.confidence
        }));

    console.info(`OCR page ${pageNumber}: ${words.length} word boxes extracted.`);


    await saveOcrRecord(
        pageNumber,
        text,
        words,
        canvas.width,
        canvas.height
    );

    const record = await getOcrRecord(pageNumber);

    renderOcrTextLayer(pageNumber, record);

    return text;
}


async function showOcrForPage(pageNumber) {
    const record = await getOcrRecord(pageNumber);

    if (elements.ocrOutput) {
        elements.ocrOutput.textContent = record?.text ||
            "No OCR text saved for this page yet. Run Recognise Current Page.";
    }

    renderOcrTextLayer(pageNumber, record);
}

async function runOcr(mode) {
    if (!pdf || ocrBusy) return;
    setOcrBusy(true);
    try {
        const pages = mode === "all"
            ? Array.from({ length: pdf.numPages }, (_, i) => i + 1)
            : [selectedPageNumber];
        let processed = 0;
        let skipped = 0;
        let ocrCompleted = false;
        for (const pageNumber of pages) {
            const saved = await getOcrRecord(pageNumber);
            if (mode === "all" && saved) {
                skipped++;
                continue;
            }
            const text = await recognisePage(pageNumber);
            if (text) processed++;
        }
        await showOcrForPage(selectedPageNumber);
        ocrCompleted = true;
        setOcrStatus(mode === "all"
            ? `OCR finished. ${processed} page(s) processed; ${skipped} already had saved OCR.`
            : `OCR finished for page ${selectedPageNumber}.`);
    } catch (error) {
        console.error("OCR failed:", error);
        setOcrStatus(`OCR failed: ${error.message || "Please try again."}`);
    } finally {
        if (ocrWorker) {
            try { await ocrWorker.terminate(); } catch (error) {
                console.warn("Could not terminate OCR worker:", error);
            }
            ocrWorker = null;
        }
        setOcrBusy(false);

        // Refresh existing search results after OCR processing.
        if (ocrCompleted && activeSearchQuery) {
            await searchDocument(activeSearchQuery);
        }
    }
}

if (elements.ocrPanelToggle && elements.ocrPanel) {
    elements.ocrPanelToggle.addEventListener("click", async () => {
        const willOpen = elements.ocrPanel.hidden;
        elements.ocrPanel.hidden = !willOpen;
        elements.ocrPanelToggle.classList.toggle("active", willOpen);
        elements.ocrPanelToggle.setAttribute("aria-expanded", String(willOpen));
        if (willOpen && pdf) await showOcrForPage(selectedPageNumber);
    });
}
const ocrPanelClose = document.getElementById("ocrPanelClose");
if (ocrPanelClose && elements.ocrPanel) {
    ocrPanelClose.addEventListener("click", () => {
        elements.ocrPanel.hidden = true;
        elements.ocrPanelToggle?.classList.remove("active");
        elements.ocrPanelToggle?.setAttribute("aria-expanded", "false");
    });
}

if (elements.ocrCurrentPage) {
    elements.ocrCurrentPage.addEventListener("click", () => runOcr("current"));
}
if (elements.ocrAllPages) {
    elements.ocrAllPages.addEventListener("click", () => runOcr("all"));
}
if (elements.ocrClearPage) {
    elements.ocrClearPage.addEventListener("click", async () => {
        if (!pdf || ocrBusy) return;
        setOcrBusy(true);
        try {
            await deleteOcrRecord(selectedPageNumber);
            await showOcrForPage(selectedPageNumber);
            setOcrStatus(`Saved OCR cleared for page ${selectedPageNumber}.`);
        } catch (error) {
            console.error(error);
            setOcrStatus("Could not clear OCR for this page.");
        } finally { setOcrBusy(false); }
    });
}
if (elements.ocrClearAll) {
    elements.ocrClearAll.addEventListener("click", async () => {
        if (!pdf || ocrBusy) return;
        setOcrBusy(true);
        try {
            await deleteAllOcrRecords();
            await showOcrForPage(selectedPageNumber);
            setOcrStatus("All saved OCR data for this document was cleared.");
        } catch (error) {
            console.error(error);
            setOcrStatus("Could not clear saved OCR data.");
        } finally { setOcrBusy(false); }
    });
}

// Keep the OCR result panel in sync when the user changes the selected page.
const originalSelectPage = selectPage;
selectPage = function(pageNumber, ...args) {
    const result = originalSelectPage.call(this, pageNumber, ...args);
    if (elements.ocrPanel && !elements.ocrPanel.hidden && pdf) {
        showOcrForPage(pageNumber).catch(error => console.warn("OCR display update failed:", error));
    }
    return result;
};

setupDocumentSearch();
loadDocument();
setupKeyboardShortcuts();
