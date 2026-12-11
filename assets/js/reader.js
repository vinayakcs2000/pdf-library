import {
    PDFJS_URL,
    PDFJS_WORKER_URL,
    PROGRESS_KEY,
    RECENT_KEY
} from "./config.js";

const pdfjsLib = await import(PDFJS_URL);
pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER_URL;


const params = new URLSearchParams(location.search);
const documentId = params.get("id");

const $ = id => document.getElementById(id);

const elements = {
    title: $("documentTitle"),
    status: $("pageStatus"),
    viewport: $("pdfViewport"),
    pages: $("pdfPagesContainer"),
    loading: $("pdfLoading"),
    error: $("readerError"),
    pageInput: $("pageInput"),
    totalPages: $("totalPages"),
    zoomValue: $("zoomValue"),
    progressBar: $("progressBar"),
    progressText: $("progressText"),
    renderProgressText: $("renderProgressText"),
    renderProgressBar: $("renderProgressBar"),
    renderPageCounts: $("renderPageCounts"),
    searchInput: $("pdfSearch"),
    ocrButton: $("ocrCurrentPageBtn"),
    clearOcrButton: $("clearOcrBtn"),
    refreshOcrButton: $("refreshOcrBtn"),
    ocrAllButton: $("ocrAllPagesBtn"),
    removeAllOcrButton: $("removeAllOcrBtn"),
    cancelOcrButton: $("cancelOcrBtn"),
    ocrDropdown: document.querySelector(".ocr-dropdown"),
    ocrStatus: $("ocrStatus"),
    searchResults: $("searchResults"),
    download: $("downloadBtn"),
    thumbnailList: $("thumbnailList"),
    thumbnailStatus: $("thumbnailStatus"),
    thumbnailListViewBtn: $("thumbnailListViewBtn"),
    thumbnailGridViewBtn: $("thumbnailGridViewBtn"),
    bookmarkList: $("bookmarkList"),
    viewMode: $("viewMode"),
    fitMode: $("fitMode")
};

let pdf = null;
let currentPage = 1;
let zoom = 1;
let fitMode = "page";
let viewMode = "continuous";

let pageElements = new Map();
let searchIndex = [];
// Tracks pages successfully rendered at least once.
let renderedPageNumbers = new Set();
// Main PDF page rendering queue
let renderQueue = [];
let activePageRenders = 0;

const MAX_CONCURRENT_RENDERS = 2;
let pageObserver = null;
let renderObserver = null;
let pageScrollHandler = null;
let thumbnailObserver = null;
let resizeTimer = null;
let rendering = false;
let currentQuery = "";

// Background rendering runs only when the main queue is idle.
let backgroundRenderTimer = null;
let backgroundRenderAttemptedPages = new Set();

const BACKGROUND_RENDER_DELAY = 500;

/* =========================================
   OCR STORAGE - INDEXEDDB
========================================= */

const OCR_DB_NAME = "pdf-library-ocr";
const OCR_DB_VERSION = 1;
const OCR_STORE_NAME = "pages";

let ocrDatabasePromise = null;

function openOcrDatabase() {
    if (ocrDatabasePromise) return ocrDatabasePromise;

    ocrDatabasePromise = new Promise((resolve, reject) => {
        const request = indexedDB.open(
            OCR_DB_NAME,
            OCR_DB_VERSION
        );

        request.onupgradeneeded = () => {
            const database = request.result;

            if (!database.objectStoreNames.contains(OCR_STORE_NAME)) {
                database.createObjectStore(OCR_STORE_NAME, {
                    keyPath: "id"
                });
            }
        };

        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });

    return ocrDatabasePromise;
}

async function getOcrPage(pageNumber) {
    const database = await openOcrDatabase();

    return new Promise((resolve, reject) => {
        const transaction = database.transaction(
            OCR_STORE_NAME,
            "readonly"
        );

        const store = transaction.objectStore(OCR_STORE_NAME);
        const request = store.get(`${documentId}:${pageNumber}`);

        request.onsuccess = () => resolve(request.result || null);
        request.onerror = () => reject(request.error);
    });
}

let ocrStatusRequestId = 0;

async function updateOcrPageStatus(pageNumber) {
    const requestId = ++ocrStatusRequestId;

    try {
        const savedOcr = await getOcrPage(pageNumber);

        // Ignore outdated requests after the user navigates.
        if (
            requestId !== ocrStatusRequestId ||
            pageNumber !== currentPage
        ) {
            return;
        }

        if (!savedOcr) {
            elements.ocrStatus.textContent =
                `OCR not processed: Page ${pageNumber}`;
            return;
        }

        const words = savedOcr.words || [];

        const confidence = words.length
            ? words.reduce(
                (sum, word) => sum + Number(word.confidence || 0),
                0
            ) / words.length
            : null;

        elements.ocrStatus.textContent = confidence === null
            ? `OCR available: Page ${pageNumber}`
            : `Page ${pageNumber} · OCR confidence: ${Math.round(confidence)}%`;

    } catch (error) {
        console.error("OCR status check failed:", error);

        if (requestId === ocrStatusRequestId) {
            elements.ocrStatus.textContent =
                "Unable to check OCR status.";
        }
    }
}


async function saveOcrPage(
    pageNumber,
    imageWidth,
    imageHeight,
    words,
    lines
) {
    const database = await openOcrDatabase();

    const record = {
        id: `${documentId}:${pageNumber}`,
        documentId,
        pageNumber,
        imageWidth,
        imageHeight,
        words,
        lines,
        savedAt: new Date().toISOString()
    };

    return new Promise((resolve, reject) => {
        const transaction = database.transaction(
            OCR_STORE_NAME,
            "readwrite"
        );

        transaction.objectStore(OCR_STORE_NAME).put(record);

        transaction.oncomplete = () => resolve(record);
        transaction.onerror = () => reject(transaction.error);
    });
}


/* =========================================
   DELETE SAVED OCR DATA
========================================= */

async function deleteOcrPage(pageNumber) {
    const database = await openOcrDatabase();

    return new Promise((resolve, reject) => {
        const transaction = database.transaction(
            OCR_STORE_NAME,
            "readwrite"
        );

        transaction.objectStore(OCR_STORE_NAME).delete(
            `${documentId}:${pageNumber}`
        );

        transaction.oncomplete = () => resolve(true);
        transaction.onerror = () => reject(transaction.error);
    });
}


async function improveLowConfidenceLines(worker, sourceCanvas, lines) {
    const confidenceThreshold = 75;
    const padding = 35;

    const improvedLines = lines.map(line => ({
        ...line,
        words: [...line.words]
    }));

    // Retry only lines containing low-confidence words.
    const linesToRetry = improvedLines.filter(line =>
        line.words.some(word => word.confidence < confidenceThreshold)
    );

    console.log(
        "Lines selected for second OCR pass:",
        linesToRetry.length
    );

    if (!linesToRetry.length) {
        return improvedLines;
    }

    // PSM 7 tells Tesseract to treat each crop as one text line.
    await worker.setParameters({
        tessedit_pageseg_mode: "7",
        preserve_interword_spaces: "1"
    });

    try {
        for (const line of linesToRetry) {
            const cropX = Math.max(
                0,
                Math.floor(line.x0 - padding)
            );

            const cropY = Math.max(
                0,
                Math.floor(line.y0 - padding)
            );

            const cropRight = Math.min(
                sourceCanvas.width,
                Math.ceil(line.x1 + padding)
            );

            const cropBottom = Math.min(
                sourceCanvas.height,
                Math.ceil(line.y1 + padding)
            );

            const cropWidth = cropRight - cropX;
            const cropHeight = cropBottom - cropY;

            if (cropWidth <= 0 || cropHeight <= 0) {
                continue;
            }

            const cropCanvas = document.createElement("canvas");

            cropCanvas.width = cropWidth;
            cropCanvas.height = cropHeight;

            const cropContext = cropCanvas.getContext("2d");

            if (!cropContext) continue;

            // Copy only the original low-confidence line area.
            cropContext.drawImage(
                sourceCanvas,
                cropX,
                cropY,
                cropWidth,
                cropHeight,
                0,
                0,
                cropWidth,
                cropHeight
            );

            const retryResult = await worker.recognize(
                cropCanvas,
                {},
                { blocks: true }
            );

            const retryLines = (retryResult.data.blocks || [])
                .flatMap(block =>
                    (block.paragraphs || []).flatMap(paragraph =>
                        paragraph.lines || []
                    )
                );

            const retryWords = retryLines
                .flatMap(retryLine => retryLine.words || [])
                .filter(word =>
                    word.text?.trim() && word.bbox
                )
                .map(word => ({
                    text: word.text.trim(),
                    x0: word.bbox.x0 + cropX,
                    y0: word.bbox.y0 + cropY,
                    x1: word.bbox.x1 + cropX,
                    y1: word.bbox.y1 + cropY,
                    confidence: word.confidence
                }))
                .sort((a, b) => a.x0 - b.x0);

            if (!retryWords.length) continue;

            const originalAverage =
                line.words.reduce(
                    (sum, word) => sum + word.confidence,
                    0
                ) / line.words.length;

            const retryAverage =
                retryWords.reduce(
                    (sum, word) => sum + word.confidence,
                    0
                ) / retryWords.length;

            // Avoid replacing a line if the second pass loses
            // too many of its original words.
            const enoughWords =
                retryWords.length >=
                Math.max(1, Math.floor(line.words.length * 0.7));

            console.log("Second OCR line comparison:", {
                originalText: line.words.map(word => word.text).join(" "),
                retryText: retryWords.map(word => word.text).join(" "),
                originalConfidence: Math.round(originalAverage),
                retryConfidence: Math.round(retryAverage),
                enoughWords
            });

            // Keep the second result only when it is better.
            if (enoughWords && retryAverage > originalAverage) {
                line.words = retryWords;

                line.x0 = Math.min(
                    ...retryWords.map(word => word.x0)
                );

                line.y0 = Math.min(
                    ...retryWords.map(word => word.y0)
                );

                line.x1 = Math.max(
                    ...retryWords.map(word => word.x1)
                );

                line.y1 = Math.max(
                    ...retryWords.map(word => word.y1)
                );

                console.log(
                    "Improved OCR line:",
                    retryWords.map(word => word.text).join(" ")
                );
            }
        }
    } finally {
        // Restore normal page recognition settings.
        await worker.setParameters({
            tessedit_pageseg_mode: "3",
            preserve_interword_spaces: "1"
        });
    }

    return improvedLines;
}

/* =========================================
   OCR JOB MANAGEMENT
========================================= */

let activeOcrJob = null;

function setOcrStatus(message) {
    if (elements.ocrStatus) {
        elements.ocrStatus.textContent = message;
    }
}

function closeOcrDropdown() {
    if (elements.ocrDropdown) {
        elements.ocrDropdown.open = false;
    }
}

function setOcrControlsBusy(busy) {
    [
        elements.ocrButton,
        elements.ocrAllButton,
        elements.clearOcrButton,
        elements.refreshOcrButton,
        elements.removeAllOcrButton
    ].forEach(button => {
        if (button) button.disabled = busy;
    });

    if (elements.cancelOcrButton) {
        elements.cancelOcrButton.disabled = !busy;
    }
}

function checkOcrCancellation(job) {
    if (job.cancelled) {
        throw new Error("OCR_CANCELLED");
    }
}

async function terminateOcrWorker(job) {
    const worker = job.worker;

    // Set to null first so cancellation and finally
    // cannot attempt to terminate the same worker twice.
    job.worker = null;

    if (worker) {
        try {
            await worker.terminate();
        } catch (error) {
            console.warn("OCR worker termination:", error);
        }
    }
}


/* =========================================
   RECOGNISE ONE PAGE USING A SHARED WORKER
========================================= */

async function performOcrForPage(pageNumber, worker, job) {
    checkOcrCancellation(job);

    const page = await pdf.getPage(pageNumber);

    checkOcrCancellation(job);

    const ocrScale = 6;

    const viewport = page.getViewport({
        scale: ocrScale
    });

    const canvas = document.createElement("canvas");

    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);

    const context = canvas.getContext("2d");

    if (!context) {
        throw new Error("Could not create OCR canvas context.");
    }

    await page.render({
        canvasContext: context,
        viewport
    }).promise;

    checkOcrCancellation(job);

    await worker.setParameters({
        tessedit_pageseg_mode: "3",
        preserve_interword_spaces: "1"
    });

    checkOcrCancellation(job);

    const result = await worker.recognize(
        canvas,
        {},
        { blocks: true }
    );

    checkOcrCancellation(job);

    const recognisedLines = (result.data.blocks || [])
        .flatMap(block =>
            (block.paragraphs || []).flatMap(paragraph =>
                paragraph.lines || []
            )
        );

    let lines = recognisedLines
        .map(line => {
            const lineWords = (line.words || [])
                .filter(word =>
                    word.text?.trim() && word.bbox
                )
                .map(word => ({
                    text: word.text.trim(),
                    x0: word.bbox.x0,
                    y0: word.bbox.y0,
                    x1: word.bbox.x1,
                    y1: word.bbox.y1,
                    confidence: word.confidence
                }))
                .sort((a, b) => a.x0 - b.x0);

            if (!lineWords.length) return null;

            return {
                x0: Math.min(...lineWords.map(word => word.x0)),
                y0: Math.min(...lineWords.map(word => word.y0)),
                x1: Math.max(...lineWords.map(word => word.x1)),
                y1: Math.max(...lineWords.map(word => word.y1)),
                words: lineWords
            };
        })
        .filter(Boolean)
        .sort((a, b) => a.y0 - b.y0);

    checkOcrCancellation(job);

    lines = await improveLowConfidenceLines(
        worker,
        canvas,
        lines
    );

    checkOcrCancellation(job);

    const words = lines.flatMap(line => line.words);

    if (!words.length) {
        return {
            pageNumber,
            words: [],
            saved: false
        };
    }

    const ocrData = await saveOcrPage(
        pageNumber,
        canvas.width,
        canvas.height,
        words,
        lines
    );

    checkOcrCancellation(job);

    // Display OCR immediately if this page is currently rendered.
    displayOcrText(pageNumber, ocrData);

    return {
        pageNumber,
        words,
        saved: true,
        confidence: words.reduce(
            (sum, word) => sum + Number(word.confidence || 0),
            0
        ) / words.length
    };
}


/* =========================================
   RUN OCR JOB
========================================= */

async function runOcrJob(mode, targetPage = currentPage) {
    if (!pdf || activeOcrJob) return;

    const job = {
        cancelled: false,
        worker: null
    };

    activeOcrJob = job;

    setOcrControlsBusy(true);
    closeOcrDropdown();

    let completed = 0;
    let skipped = 0;
    let failed = 0;

    try {
        setOcrStatus("Loading OCR library...");

        const { createWorker } = await import(
            "https://cdn.jsdelivr.net/npm/tesseract.js@6/+esm"
        );

        checkOcrCancellation(job);

        // One worker is reused sequentially for every page.
        job.worker = await createWorker("eng");

        checkOcrCancellation(job);

        await job.worker.setParameters({
            tessedit_pageseg_mode: "3",
            preserve_interword_spaces: "1"
        });

        const pages = mode === "all"
            ? Array.from(
                { length: pdf.numPages },
                (_, index) => index + 1
            )
            : [targetPage];

        for (const pageNumber of pages) {
            checkOcrCancellation(job);

            // Do not overwrite existing OCR during OCR All.
            if (mode === "all") {
                const existing = await getOcrPage(pageNumber);

                checkOcrCancellation(job);

                if (existing) {
                    skipped++;
                    continue;
                }
            }

            if (mode === "single" || mode === "refresh") {
                setOcrStatus(`Preparing OCR for page ${pageNumber}...`);
            } else {
                setOcrStatus(
                    `OCR processing: ${pageNumber} of ${pdf.numPages}...`
                );
            }

            try {
                const result = await performOcrForPage(
                    pageNumber,
                    job.worker,
                    job
                );

                checkOcrCancellation(job);

                if (result.saved) {
                    completed++;
                } else {
                    failed++;
                }

            } catch (error) {
                if (job.cancelled || error.message === "OCR_CANCELLED") {
                    throw error;
                }

                console.error(
                    `OCR failed on page ${pageNumber}:`,
                    error
                );

                failed++;
            }
        }

        checkOcrCancellation(job);

        // Rebuild the search index once after processing all pages.
        await buildSearchIndex();

        if (mode === "all") {
            setOcrStatus(
                `OCR finished: ${completed} processed, ${skipped} already available, ${failed} without text or failed.`
            );
        } else if (completed > 0) {
            await updateOcrPageStatus(targetPage);
        } else if (failed > 0) {
            setOcrStatus(`No text detected on page ${targetPage}.`);
        } else {
            await updateOcrPageStatus(targetPage);
        }

    } catch (error) {
        if (job.cancelled || error.message === "OCR_CANCELLED") {
            setOcrStatus(
                `OCR cancelled. ${completed} page(s) completed.`
            );
        } else {
            console.error("OCR job failed:", error);
            setOcrStatus("OCR failed. Please try again.");
        }

    } finally {
        await terminateOcrWorker(job);

        if (activeOcrJob === job) {
            activeOcrJob = null;
        }

        setOcrControlsBusy(false);
    }
}


/* =========================================
   OCR BUTTON ACTIONS
========================================= */

async function runOcrForCurrentPage() {
    return runOcrJob("single", currentPage);
}

async function runOcrForAllPages() {
    return runOcrJob("all");
}

async function refreshOcrForCurrentPage() {
    if (!pdf || activeOcrJob) return;

    const pageNumber = currentPage;

    try {
        setOcrStatus(`Refreshing OCR for page ${pageNumber}...`);

        await deleteOcrPage(pageNumber);

        const pageData = pageElements.get(pageNumber);

        pageData?.textLayer
            .querySelectorAll(".ocr-line")
            .forEach(line => line.remove());

        await buildSearchIndex();

        return runOcrJob("refresh", pageNumber);

    } catch (error) {
        console.error("OCR refresh failed:", error);
        setOcrStatus("Unable to refresh OCR.");
    }
}


/* =========================================
   REMOVE OCR FROM CURRENT PAGE
========================================= */

async function removeOcrForCurrentPage() {
    if (!pdf || activeOcrJob) return;

    const pageNumber = currentPage;

    try {
        setOcrControlsBusy(true);
        closeOcrDropdown();

        setOcrStatus(`Removing OCR from page ${pageNumber}...`);

        await deleteOcrPage(pageNumber);

        const pageData = pageElements.get(pageNumber);

        pageData?.textLayer
            .querySelectorAll(".ocr-line")
            .forEach(line => line.remove());

        await buildSearchIndex();

        if (currentQuery) {
            applySearchHighlights(currentQuery);
        }

        await updateOcrPageStatus(pageNumber);

    } catch (error) {
        console.error("OCR removal failed:", error);
        setOcrStatus("Unable to remove OCR data.");

    } finally {
        setOcrControlsBusy(false);
    }
}


/* =========================================
   REMOVE ALL OCR FOR THIS DOCUMENT
========================================= */

async function deleteAllOcrPages() {
    const database = await openOcrDatabase();

    return new Promise((resolve, reject) => {
        const transaction = database.transaction(
            OCR_STORE_NAME,
            "readwrite"
        );

        const store = transaction.objectStore(OCR_STORE_NAME);
        const request = store.openCursor();

        request.onsuccess = () => {
            const cursor = request.result;

            if (!cursor) return;

            // Delete only records belonging to this document.
            if (cursor.value.documentId === documentId) {
                cursor.delete();
            }

            cursor.continue();
        };

        transaction.oncomplete = () => resolve(true);
        transaction.onerror = () => reject(transaction.error);
        transaction.onabort = () => reject(transaction.error);
    });
}

async function removeAllOcrForDocument() {
    if (!pdf || activeOcrJob) return;

    try {
        setOcrControlsBusy(true);
        closeOcrDropdown();

        setOcrStatus("Removing all OCR for this document...");

        await deleteAllOcrPages();

        // Remove visible OCR overlays from all currently loaded pages.
        pageElements.forEach(pageData => {
            pageData.textLayer
                .querySelectorAll(".ocr-line")
                .forEach(line => line.remove());
        });

        await buildSearchIndex();

        if (currentQuery) {
            applySearchHighlights(currentQuery);
        }

        await updateOcrPageStatus(currentPage);

        setOcrStatus("All OCR data removed for this document.");

    } catch (error) {
        console.error("Remove all OCR failed:", error);
        setOcrStatus("Unable to remove all OCR data.");

    } finally {
        setOcrControlsBusy(false);
    }
}


/* =========================================
   CANCEL OCR
========================================= */

async function cancelOcr() {
    const job = activeOcrJob;

    if (!job) return;

    job.cancelled = true;

    setOcrStatus("Cancelling OCR...");

    // Terminating the worker interrupts an active recognition operation.
    await terminateOcrWorker(job);
}


/* =========================================
   REGISTER OCR EVENTS
========================================= */

elements.ocrButton?.addEventListener(
    "click",
    runOcrForCurrentPage
);

elements.ocrAllButton?.addEventListener(
    "click",
    runOcrForAllPages
);

elements.clearOcrButton?.addEventListener(
    "click",
    removeOcrForCurrentPage
);

elements.refreshOcrButton?.addEventListener(
    "click",
    refreshOcrForCurrentPage
);

elements.removeAllOcrButton?.addEventListener(
    "click",
    removeAllOcrForDocument
);

elements.cancelOcrButton?.addEventListener(
    "click",
    cancelOcr
);


/* =========================================
   STORAGE
========================================= */

function readStorage(key, fallback) {
    try {
        return JSON.parse(localStorage.getItem(key)) ?? fallback;
    } catch {
        return fallback;
    }
}



function saveStorage(key, value) {
    localStorage.setItem(key, JSON.stringify(value));
}

function documentStorageKey(type) {
    return `pdf-library-${type}-${documentId}`;
}



/* =========================================
   SIDEBAR TABS
========================================= */

document.querySelectorAll(".sidebar-tab").forEach(button => {
    button.addEventListener("click", () => {
        document.querySelectorAll(".sidebar-tab").forEach(tab => {
            tab.classList.remove("active");
        });

        document.querySelectorAll(".sidebar-panel").forEach(panel => {
            panel.classList.remove("active");
        });

        button.classList.add("active");
        $(button.dataset.tab).classList.add("active");
    });
});

/* =========================================
   RECENT DOCUMENTS
========================================= */

function rememberRecent(id) {
    let recent = readStorage(RECENT_KEY, []);

    recent = [
        id,
        ...recent.filter(item => item !== id)
    ].slice(0, 20);

    saveStorage(RECENT_KEY, recent);
}

/* =========================================
   READING PROGRESS
========================================= */

function saveProgress() {
    if (!pdf) return;

    const progress = readStorage(PROGRESS_KEY, {});

    progress[documentId] = {
        page: currentPage,
        totalPages: pdf.numPages,
        updatedAt: new Date().toISOString()
    };

    saveStorage(PROGRESS_KEY, progress);
    updateProgress();
}

function updateProgress() {
    if (!pdf) return;

    const percent = Math.round(
        (currentPage / pdf.numPages) * 100
    );

    elements.progressBar.style.width = `${percent}%`;
    elements.progressText.textContent = `${percent}% completed`;
    elements.status.textContent = `Page ${currentPage} of ${pdf.numPages}`;
    elements.pageInput.value = currentPage;

    updateActiveThumbnail();
}

/* =========================================
   READING SETTINGS
========================================= */

function loadSettings() {
    const settings = readStorage(
        documentStorageKey("settings"),
        {
            zoom: 1,
            fitMode: "width",
            viewMode: "continuous"
        }
    );

    zoom = Math.max(0.5, Math.min(Number(settings.zoom) || 1, 3));
    fitMode = settings.fitMode || "width";
    viewMode = settings.viewMode || "continuous";

    elements.fitMode.value = fitMode;
    elements.viewMode.value = viewMode;

    updateZoomLabels();
}

function saveSettings() {
    saveStorage(documentStorageKey("settings"), {
        zoom,
        fitMode,
        viewMode
    });
}

function updateZoomLabels() {
    const percent = `${Math.round(zoom * 100)}%`;

    elements.zoomValue.textContent = percent;
    $("settingsZoomValue").textContent = percent;
}

function getPageScale(baseViewport) {
    const availableWidth = Math.max(
        200,
        elements.viewport.clientWidth - 50
    );

    const availableHeight = Math.max(
        200,
        elements.viewport.clientHeight - 50
    );

    if (fitMode === "width") {
        return availableWidth / baseViewport.width;
    }

    if (fitMode === "page") {
        return Math.min(
            availableWidth / baseViewport.width,
            availableHeight / baseViewport.height
        );
    }

    return Math.min(
        availableWidth / baseViewport.width,
        1.5
    ) * zoom;
}

/* =========================================
   CREATE PAGE ELEMENTS
========================================= */

function createPageElement(pageNumber) {
    const wrapper = document.createElement("div");
    wrapper.className = "pdf-page";
    wrapper.dataset.page = pageNumber;

    const canvas = document.createElement("canvas");
    canvas.className = "pdf-page-canvas";

    const textLayer = document.createElement("div");
    textLayer.className = "textLayer";

    wrapper.append(canvas, textLayer);
    elements.pages.appendChild(wrapper);

    const pageData = {
        wrapper,
        canvas,
        textLayer,
        rendered: false,
        rendering: false,
        pendingRelease: false
    };

    pageElements.set(pageNumber, pageData);

    return pageData;
}

/* =========================================
   DISPLAY OCR TEXT ON PDF PAGE
========================================= */


function displayOcrText(pageNumber, ocrData) {
    const pageData = pageElements.get(pageNumber);

    if (!pageData || !ocrData) return;

    const { textLayer } = pageData;

    textLayer.querySelectorAll(".ocr-line").forEach(line => {
        line.remove();
    });

    const layerWidth = textLayer.clientWidth;
    const layerHeight = textLayer.clientHeight;

    if (!layerWidth || !layerHeight) return;

    // Support previously saved OCR records that contain words only.
    let lines = ocrData.lines;

    if (!lines?.length) {
        const sortedWords = [...(ocrData.words || [])]
            .sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);

        lines = [];

        sortedWords.forEach(word => {
            const wordCenter = (word.y0 + word.y1) / 2;
            const wordHeight = word.y1 - word.y0;

            let line = lines.find(item => {
                const center = (item.y0 + item.y1) / 2;
                const tolerance = Math.max(
                    wordHeight,
                    item.y1 - item.y0
                ) * 0.6;

                return Math.abs(center - wordCenter) <= tolerance;
            });

            if (!line) {
                line = {
                    x0: word.x0,
                    y0: word.y0,
                    x1: word.x1,
                    y1: word.y1,
                    words: []
                };

                lines.push(line);
            }

            line.words.push(word);

            line.x0 = Math.min(line.x0, word.x0);
            line.y0 = Math.min(line.y0, word.y0);
            line.x1 = Math.max(line.x1, word.x1);
            line.y1 = Math.max(line.y1, word.y1);
        });

        lines.forEach(line => {
            line.words.sort((a, b) => a.x0 - b.x0);
        });

        lines.sort((a, b) => a.y0 - b.y0);
    }

    lines.forEach(line => {
        const container = document.createElement("div");

        container.className = "ocr-line";

        const left =
            (line.x0 / ocrData.imageWidth) * layerWidth;

        const top =
            (line.y0 / ocrData.imageHeight) * layerHeight;

        const height =
            ((line.y1 - line.y0) / ocrData.imageHeight) *
            layerHeight;

        const fontSize = Math.max(height * 0.8, 1);

        container.style.left = `${left}px`;
        container.style.top = `${top}px`;
        container.style.fontSize = `${fontSize}px`;
        container.style.lineHeight = `${Math.max(height, 1)}px`;

        // Match the rendered OCR text width to its detected width.
        const lineText = line.words
            .map(word => word.text)
            .join(" ");

        const measureCanvas = document.createElement("canvas");
        const measureContext = measureCanvas.getContext("2d");

        measureContext.font = `${fontSize}px Arial`;

        const naturalWidth = measureContext.measureText(lineText).width;

        const targetWidth =
            ((line.x1 - line.x0) / ocrData.imageWidth) * layerWidth;

        if (naturalWidth > 0 && targetWidth > 0) {
            const scaleX = targetWidth / naturalWidth;

            container.style.width = `${naturalWidth}px`;
            container.style.transform = `scaleX(${scaleX})`;
            container.style.transformOrigin = "left top";
        }

        line.words.forEach((word, index) => {
            if (index > 0) {
                // Real whitespace, preserved when copying.
                container.appendChild(
                    document.createTextNode(" ")
                );
            }

            const span = document.createElement("span");

            span.className = "ocr-word";
            span.textContent = word.text;

            container.appendChild(span);
        });

        textLayer.appendChild(container);
    });
}


/* =========================================
   OCR CUSTOM TEXT SELECTION
========================================= */

document.addEventListener("selectionchange", function () {
    if (!window.CSS?.highlights || !window.Highlight) {
        return;
    }

    const selection = window.getSelection();

    if (!selection || selection.isCollapsed || !selection.rangeCount) {
        CSS.highlights.delete("ocr-user-selection");
        return;
    }

    const range = selection.getRangeAt(0);

    const hasOcrText = Array.from(
        document.querySelectorAll(".ocr-line")
    ).some(line => {
        try {
            return range.intersectsNode(line);
        } catch {
            return false;
        }
    });

    if (!hasOcrText) {
        CSS.highlights.delete("ocr-user-selection");
        return;
    }

    CSS.highlights.set(
        "ocr-user-selection",
        new Highlight(range.cloneRange())
    );
});




/* =========================================
   SEARCH HIGHLIGHTING
========================================= */

function clearSearchHighlights() {
    currentQuery = "";

    if (window.CSS?.highlights) {
        CSS.highlights.delete("pdf-search-highlight");
    }

    document.querySelectorAll(".pdf-search-fallback").forEach(node => {
        node.classList.remove("pdf-search-fallback");
    });
}


// Find matching text across multiple text nodes.
function getTextMatches(container, query) {
    const walker = document.createTreeWalker(
        container,
        NodeFilter.SHOW_TEXT
    );

    const segments = [];
    let fullText = "";
    let node;

    while ((node = walker.nextNode())) {
        const value = node.textContent || "";

        if (!value.length) continue;

        segments.push({
            node,
            start: fullText.length,
            end: fullText.length + value.length
        });

        fullText += value;
    }

    const lowerText = fullText.toLowerCase();
    const lowerQuery = query.toLowerCase();

    const matches = [];

    function getPosition(index) {
        for (let i = 0; i < segments.length; i++) {
            const segment = segments[i];

            if (
                index >= segment.start &&
                index < segment.end
            ) {
                return {
                    node: segment.node,
                    offset: index - segment.start
                };
            }
        }

        if (index === fullText.length && segments.length) {
            const last = segments[segments.length - 1];

            return {
                node: last.node,
                offset: last.node.textContent.length
            };
        }

        return null;
    }

    let position = 0;

    while (
        (position = lowerText.indexOf(lowerQuery, position)) !== -1
    ) {
        const start = getPosition(position);
        const end = getPosition(position + query.length);

        if (start && end) {
            const range = document.createRange();

            range.setStart(start.node, start.offset);
            range.setEnd(end.node, end.offset);

            matches.push(range);
        }

        position += query.length;
    }

    return matches;
}

function applySearchHighlights(query) {
    clearSearchHighlights();

    if (!query) return;

    currentQuery = query;

    const ranges = [];

    pageElements.forEach(pageData => {
        const matches = getTextMatches(
            pageData.textLayer,
            query
        );

        ranges.push(...matches);

        if (!window.CSS?.highlights) {
            matches.forEach(range => {
                let node = range.startContainer.parentElement;

                while (node && !node.classList.contains("ocr-word")) {
                    node = node.parentElement;
                }

                node?.classList.add("pdf-search-fallback");
            });
        }
    });

    if (window.CSS?.highlights && window.Highlight) {
        CSS.highlights.set(
            "pdf-search-highlight",
            new Highlight(...ranges)
        );
    }
}

// Scroll to the actual matching text, not just the page.
function scrollToSearchText(pageNumber, query, occurrence = 0) {
    const pageData = pageElements.get(pageNumber);

    if (!pageData) return;

    const matches = getTextMatches(
        pageData.textLayer,
        query
    );

    const range = matches[occurrence] || matches[0];

    if (!range) return;

    const rect = range.getBoundingClientRect();
    const viewportRect = elements.viewport.getBoundingClientRect();

    const targetTop =
        elements.viewport.scrollTop +
        rect.top -
        viewportRect.top -
        100;

    elements.viewport.scrollTo({
        top: Math.max(0, targetTop),
        behavior: "smooth"
    });
}

/* =========================================
   RELEASE OFF-SCREEN PDF PAGE MEMORY
========================================= */

function releasePage(pageData) {
    if (!pageData) return;

    if (pageData.rendering) {
        pageData.pendingRelease = true;
        return;
    }

    if (!pageData.rendered) {
        pageData.pendingRelease = false;
        return;
    }

    pageData.canvas.width = 0;
    pageData.canvas.height = 0;

    pageData.textLayer.replaceChildren();

    pageData.rendered = false;
    pageData.pendingRelease = false;
}


/* =========================================
   CONTROLLED PDF PAGE RENDER QUEUE
========================================= */

function queuePageRender(pageNumber) {
    const pageData = pageElements.get(pageNumber);

    if (
        !pageData ||
        pageData.rendered ||
        pageData.rendering
    ) {
        return;
    }

    // Avoid adding the same page more than once.
    if (renderQueue.some(item => item.pageNumber === pageNumber)) {
        return;
    }

    // A new page request takes priority over background rendering.
    if (backgroundRenderTimer !== null) {
        clearTimeout(backgroundRenderTimer);
        backgroundRenderTimer = null;
    }

    renderQueue.push({ pageNumber });

    processRenderQueue();
}


function processRenderQueue() {
    while (
        activePageRenders < MAX_CONCURRENT_RENDERS &&
        renderQueue.length > 0
    ) {
        // Prioritize pages closest to the current page.
        renderQueue.sort((a, b) =>
            Math.abs(a.pageNumber - currentPage) -
            Math.abs(b.pageNumber - currentPage)
        );

        const next = renderQueue.shift();
        const pageData = pageElements.get(next.pageNumber);

        if (
            !pageData ||
            pageData.rendered ||
            pageData.rendering
        ) {
            continue;
        }

        activePageRenders++;

        renderPage(next.pageNumber)
            .catch(error => {
                console.error(
                    `Unable to render page ${next.pageNumber}:`,
                    error
                );
            })
            .finally(() => {
                activePageRenders--;

                // Continue processing normal queued pages first.
                processRenderQueue();
            });
    }

    // Start background work only when absolutely nothing is queued
    // or currently rendering.
    if (
        activePageRenders === 0 &&
        renderQueue.length === 0
    ) {
        scheduleBackgroundRender();
    }
}

function scheduleBackgroundRender() {
    if (
        !pdf ||
        rendering ||
        activePageRenders > 0 ||
        renderQueue.length > 0 ||
        backgroundRenderTimer !== null
    ) {
        return;
    }

    backgroundRenderTimer = setTimeout(() => {
        backgroundRenderTimer = null;

        // Check again because a visible page may have entered
        // the queue during the waiting period.
        if (
            !pdf ||
            rendering ||
            activePageRenders > 0 ||
            renderQueue.length > 0
        ) {
            return;
        }

        const candidates = [];

        pageElements.forEach((pageData, pageNumber) => {
            if (
                !pageData ||
                pageData.rendered ||
                pageData.rendering ||
                renderedPageNumbers.has(pageNumber) ||
                backgroundRenderAttemptedPages.has(pageNumber)
            ) {
                return;
            }

            candidates.push(pageNumber);
        });

        if (candidates.length === 0) {
            return;
        }

        // Start with the page closest to the user's current page.
        candidates.sort((a, b) =>
            Math.abs(a - currentPage) -
            Math.abs(b - currentPage)
        );

        const nextPage = candidates[0];
        const pageData = pageElements.get(nextPage);

        if (!pageData) return;

        // Do not retain the canvas if this page remains off-screen.
        pageData.pendingRelease = true;

        // Prevent repeatedly trying a page that fails to render.
        backgroundRenderAttemptedPages.add(nextPage);

        queuePageRender(nextPage);

    }, BACKGROUND_RENDER_DELAY);
}

function removeQueuedPage(pageNumber) {
    renderQueue = renderQueue.filter(
        item => item.pageNumber !== pageNumber
    );
}


/* =========================================
   PDF RENDERING PROGRESS
========================================= */

function updateRenderProgress() {
    if (!pdf) return;

    const totalPages = pdf.numPages;
    const rendered = renderedPageNumbers.size;

    // Count pages currently rendering for the first time.
    const currentlyRendering = [];

    pageElements.forEach((pageData, pageNumber) => {
        if (
            pageData.rendering &&
            !renderedPageNumbers.has(pageNumber)
        ) {
            currentlyRendering.push(pageNumber);
        }
    });

    const renderingCount = currentlyRendering.length;

    const pending = Math.max(
        0,
        totalPages - rendered - renderingCount
    );

    const percent = totalPages
        ? Math.round((rendered / totalPages) * 100)
        : 0;

    if (elements.renderProgressBar) {
        elements.renderProgressBar.style.width = `${percent}%`;
    }

    if (elements.renderProgressText) {
        elements.renderProgressText.textContent =
            `Rendered: ${percent}%`;
    }

    if (elements.renderPageCounts) {
        elements.renderPageCounts.textContent =
            `Rendered: ${rendered} | Rendering: ${renderingCount} | Pending: ${pending}`;
    }
}

/* =========================================
   RENDER ONE PDF PAGE
========================================= */

async function renderPage(pageNumber) {
    const pageData = pageElements.get(pageNumber);

    if (!pageData || pageData.rendered || pageData.rendering) {
        return;
    }

    pageData.rendering = true;

    updateRenderProgress();

    try {
        const page = await pdf.getPage(pageNumber);

        const { wrapper, canvas, textLayer } = pageData;

        const baseViewport = page.getViewport({ scale: 1 });
        const scale = getPageScale(baseViewport);
        const viewport = page.getViewport({ scale });

        const outputScale = Math.min(
            window.devicePixelRatio || 1,
            2
        );

        wrapper.style.width = `${viewport.width}px`;
        wrapper.style.height = `${viewport.height}px`;

        canvas.width = Math.floor(viewport.width * outputScale);
        canvas.height = Math.floor(viewport.height * outputScale);
        canvas.style.width = `${viewport.width}px`;
        canvas.style.height = `${viewport.height}px`;

        const context = canvas.getContext("2d");

        await page.render({
            canvasContext: context,
            viewport,
            transform: outputScale !== 1
                ? [
                    outputScale, 0,
                    0, outputScale,
                    0, 0
                ]
                : null
        }).promise;

        textLayer.replaceChildren();

        textLayer.style.width = `${viewport.width}px`;
        textLayer.style.height = `${viewport.height}px`;

        wrapper.style.setProperty(
            "--total-scale-factor",
            String(viewport.scale)
        );

        const textContent = await page.getTextContent();

        const task = new pdfjsLib.TextLayer({
            textContentSource: textContent,
            container: textLayer,
            viewport: viewport
        });

        await task.render();

        // Restore saved OCR words after rendering or zooming.
        try {
            const savedOcr = await getOcrPage(pageNumber);

            if (savedOcr) {
                displayOcrText(pageNumber, savedOcr);
            }
        } catch (error) {
            console.warn("Could not restore OCR text:", error);
        }

        pageData.rendered = true;

        // Record this page only once.
        // Re-rendering after zoom or resize won't increase the count.
        renderedPageNumbers.add(pageNumber);

        updateRenderProgress();

        if (currentQuery) {
            applySearchHighlights(currentQuery);
        }

    } catch (error) {
        console.error(`Page ${pageNumber} rendering failed:`, error);
        throw error;

    } finally {
        pageData.rendering = false;

        // Release the page if it moved off-screen
        // while PDF.js was rendering it.
        if (pageData.pendingRelease) {
            releasePage(pageData);
        }

        updateRenderProgress();
    }
}


/* =========================================
   RENDER ALL PAGES
========================================= */

async function renderAllPages() {
    if (!pdf || rendering) return;

    rendering = true;
    renderQueue = [];

    if (backgroundRenderTimer !== null) {
        clearTimeout(backgroundRenderTimer);
        backgroundRenderTimer = null;
    }

    backgroundRenderAttemptedPages.clear();

    try {
        elements.pages.replaceChildren();
        pageElements.clear();

        if (pageObserver) {
            pageObserver.disconnect();
        }

        if (renderObserver) {
            renderObserver.disconnect();
        }

        // Get the first page to calculate placeholder dimensions.
        const firstPage = await pdf.getPage(1);

        const baseViewport = firstPage.getViewport({
            scale: 1
        });

        const scale = getPageScale(baseViewport);

        const placeholderViewport = firstPage.getViewport({
            scale
        });

        // Create lightweight placeholders for all pages.
        for (let number = 1; number <= pdf.numPages; number++) {
            const pageData = createPageElement(number);

            pageData.wrapper.style.width =
                `${placeholderViewport.width}px`;

            pageData.wrapper.style.height =
                `${placeholderViewport.height}px`;
        }

        // Set up lazy rendering and page tracking.
        observePages();

        applyViewMode();

        // Render the current page first while respecting
        // the maximum concurrent rendering limit.
        activePageRenders++;

        try {
            await renderPage(currentPage);

        } finally {
            activePageRenders--;

            processRenderQueue();
        }

    } catch (error) {
        console.error("Page rendering failed:", error);

        elements.error.classList.remove("hidden");
        elements.error.textContent =
            "Unable to render PDF pages. Please try again.";

    } finally {
        rendering = false;
    }
}

/* =========================================
   PAGE VIEW MODE
========================================= */

function applyViewMode() {
    pageElements.forEach((data, pageNumber) => {
        data.wrapper.classList.toggle(
            "hidden-page",
            viewMode === "single" && pageNumber !== currentPage
        );
    });
}


function observePages() {
    // Disconnect the previous page observer.
    if (pageObserver) {
        pageObserver.disconnect();
        pageObserver = null;
    }

    // Remove the previous scroll listener to prevent duplicates.
    if (pageScrollHandler) {
        elements.viewport.removeEventListener(
            "scroll",
            pageScrollHandler
        );
    }

    // Track the page occupying the largest visible area.
    pageScrollHandler = function () {
        const viewportRect =
            elements.viewport.getBoundingClientRect();

        let bestPage = null;
        let maxVisibleHeight = 0;
        let closestCenterDistance = Infinity;

        pageElements.forEach((data, pageNumber) => {
            const rect = data.wrapper.getBoundingClientRect();

            const visibleTop = Math.max(
                rect.top,
                viewportRect.top
            );

            const visibleBottom = Math.min(
                rect.bottom,
                viewportRect.bottom
            );

            const visibleHeight = Math.max(
                0,
                visibleBottom - visibleTop
            );

            if (visibleHeight <= 0) return;

            const pageCenter =
                (rect.top + rect.bottom) / 2;

            const viewportCenter =
                (viewportRect.top + viewportRect.bottom) / 2;

            const centerDistance = Math.abs(
                pageCenter - viewportCenter
            );

            if (
                visibleHeight > maxVisibleHeight ||
                (
                    visibleHeight === maxVisibleHeight &&
                    centerDistance < closestCenterDistance
                )
            ) {
                maxVisibleHeight = visibleHeight;
                closestCenterDistance = centerDistance;
                bestPage = pageNumber;
            }
        });

        if (bestPage === null || bestPage === currentPage) {
            return;
        }

        currentPage = bestPage;

        updateOcrPageStatus(bestPage);

        if (viewMode === "single") {
            applyViewMode();
        }

        saveProgress();
    };

    elements.viewport.addEventListener(
        "scroll",
        pageScrollHandler,
        { passive: true }
    );

    // Update the page indicator immediately.
    pageScrollHandler();

    // Keep the existing lazy page-rendering observer.
    renderObserver?.disconnect();

    renderObserver = new IntersectionObserver(entries => {
        entries.forEach(entry => {
            const pageNumber = Number(
                entry.target.dataset.page
            );

            const pageData = pageElements.get(pageNumber);

            if (!pageData) return;

            if (entry.isIntersecting) {
                // The user may now need this page.
                // Keep its canvas instead of releasing it.
                pageData.pendingRelease = false;

                queuePageRender(pageNumber);

            } else {
                removeQueuedPage(pageNumber);
                releasePage(pageData);
            }
        });
    }, {
        root: elements.viewport,
        rootMargin: "900px 0px",
        threshold: 0
    });

    pageElements.forEach(data => {
        renderObserver.observe(data.wrapper);
    });
}


/* =========================================
   PAGE NAVIGATION
========================================= */

function goToPage(number) {
    if (!pdf) return;

    const pageNumber = Math.max(
        1,
        Math.min(pdf.numPages, Number(number) || 1)
    );

    const page = pageElements.get(pageNumber);

    if (!page) return;

    currentPage = pageNumber;
    updateOcrPageStatus(pageNumber);

    applyViewMode();

    page.wrapper.scrollIntoView({
        behavior: "smooth",
        block: "start"
    });

    saveProgress();
}

$("prevPage").addEventListener("click", () => {
    goToPage(currentPage - 1);
});

$("nextPage").addEventListener("click", () => {
    goToPage(currentPage + 1);
});

elements.pageInput.addEventListener("change", () => {
    goToPage(elements.pageInput.value);
});

/* =========================================
   ZOOM AND FIT SETTINGS
========================================= */

async function rerenderAtCurrentPage() {
    const targetPage = currentPage;

    await renderAllPages();

    const page = pageElements.get(targetPage);

    page?.wrapper.scrollIntoView({
        behavior: "auto",
        block: "start"
    });

    updateZoomLabels();
}

async function changeZoom(amount) {
    zoom = Math.max(0.5, Math.min(zoom + amount, 3));

    fitMode = "custom";
    elements.fitMode.value = "custom";

    saveSettings();
    updateZoomLabels();

    await rerenderAtCurrentPage();
}

$("zoomIn").addEventListener("click", () => changeZoom(0.15));
$("zoomOut").addEventListener("click", () => changeZoom(-0.15));

$("settingsZoomIn").addEventListener("click", () => changeZoom(0.15));
$("settingsZoomOut").addEventListener("click", () => changeZoom(-0.15));

elements.fitMode.addEventListener("change", async () => {
    fitMode = elements.fitMode.value;
    saveSettings();
    await rerenderAtCurrentPage();
});

elements.viewMode.addEventListener("change", () => {
    viewMode = elements.viewMode.value;

    saveSettings();
    applyViewMode();
    goToPage(currentPage);
});

$("resetSettingsBtn").addEventListener("click", async () => {
    zoom = 1;
    fitMode = "width";
    viewMode = "continuous";

    elements.fitMode.value = fitMode;
    elements.viewMode.value = viewMode;

    saveSettings();
    updateZoomLabels();

    await rerenderAtCurrentPage();
});

/* =========================================
   FULLSCREEN
========================================= */

$("fullscreenBtn").addEventListener("click", () => {
    const viewer = document.querySelector(".viewer-area");

    if (!document.fullscreenElement) {
        viewer.requestFullscreen?.();
    } else {
        document.exitFullscreen?.();
    }
});

/* =========================================
   BUILD SEARCH INDEX
========================================= */

async function buildSearchIndex() {
    elements.searchResults.textContent = "Preparing PDF search...";

    searchIndex = [];

    for (let number = 1; number <= pdf.numPages; number++) {
        const page = await pdf.getPage(number);
        const content = await page.getTextContent();

        const pdfText = content.items
        .map(item => item.str || "")
        .join(" ");

        // Get OCR text saved for this page, if available.
        const savedOcr = await getOcrPage(number);

        const ocrText = savedOcr
            ? savedOcr.words.map(word => word.text).join(" ")
            : "";

        const text = `${pdfText} ${ocrText}`.trim();

        searchIndex.push({
            page: number,
            text
        });
    }

    elements.searchResults.textContent =
        "Search is ready. Enter a word or phrase.";
}

/* =========================================
   SEARCH PDF
========================================= */

function searchPDF() {
    const query = elements.searchInput.value.trim().toLowerCase();

    elements.searchResults.replaceChildren();
    clearSearchHighlights();

    if (!query) {
        elements.searchResults.textContent = "Enter a word or phrase.";
        return;
    }

    if (!searchIndex.length) {
        elements.searchResults.textContent = "Search is still preparing.";
        return;
    }

    const matches = [];

    searchIndex.forEach(item => {
        const lowerText = item.text.toLowerCase();
        let position = 0;
        let occurrence = 0;

        while (
            (position = lowerText.indexOf(query, position)) !== -1
        ) {
            const start = Math.max(0, position - 55);

            const end = Math.min(
                item.text.length,
                position + query.length + 75
            );

            matches.push({
                page: item.page,
                occurrence,
                snippet: item.text.slice(start, end).trim()
            });

            occurrence++;
            position += query.length;

            if (matches.length >= 100) break;
        }
    });

    if (!matches.length) {
        elements.searchResults.textContent = "No matches found.";
        return;
    }

    const heading = document.createElement("p");
    heading.className = "muted";
    heading.textContent = `${matches.length} matching result(s)`;

    elements.searchResults.appendChild(heading);

    matches.forEach(match => {
        const button = document.createElement("button");
        button.className = "search-result";

        const pageLabel = document.createElement("strong");
        pageLabel.textContent = `Page ${match.page}`;

        const snippet = document.createElement("span");
        snippet.textContent = match.snippet;

        button.append(pageLabel, snippet);

        button.addEventListener("click", () => {
            goToPage(match.page);

            applySearchHighlights(query);

            requestAnimationFrame(() => {
                scrollToSearchText(
                    match.page,
                    query,
                    match.occurrence
                );
            });
        });

        elements.searchResults.appendChild(button);
    });

    applySearchHighlights(query);
}

$("searchBtn").addEventListener("click", searchPDF);

elements.searchInput.addEventListener("keydown", event => {
    if (event.key === "Enter") searchPDF();
});

$("clearSearchBtn").addEventListener("click", () => {
    elements.searchInput.value = "";
    elements.searchResults.textContent =
        "Search for words or phrases in this document.";

    clearSearchHighlights();
});

/* =========================================
   LAZY PAGE THUMBNAILS
========================================= */

function setThumbnailView(view) {
    const isGrid = view === "grid";

    elements.thumbnailList.classList.toggle(
        "thumbnail-grid-view",
        isGrid
    );

    elements.thumbnailList.classList.toggle(
        "thumbnail-list-view",
        !isGrid
    );

    elements.thumbnailListViewBtn?.classList.toggle(
        "active",
        !isGrid
    );

    elements.thumbnailGridViewBtn?.classList.toggle(
        "active",
        isGrid
    );

    elements.thumbnailListViewBtn?.setAttribute(
        "aria-pressed",
        String(!isGrid)
    );

    elements.thumbnailGridViewBtn?.setAttribute(
        "aria-pressed",
        String(isGrid)
    );
}

// Attach thumbnail view controls
elements.thumbnailListViewBtn?.addEventListener("click", () => {
    setThumbnailView("list");
});

elements.thumbnailGridViewBtn?.addEventListener("click", () => {
    setThumbnailView("grid");
});

// Default view
setThumbnailView("list");

async function buildThumbnails() {
    elements.thumbnailStatus.textContent =
        `Preparing ${pdf.numPages} page previews...`;

    elements.thumbnailList.replaceChildren();

    thumbnailObserver?.disconnect();

    // Create lightweight thumbnail placeholders.
    for (let number = 1; number <= pdf.numPages; number++) {
        const button = document.createElement("button");
        button.className = "thumbnail-item";
        button.dataset.page = number;

        const canvas = document.createElement("canvas");
        const label = document.createElement("span");

        canvas.dataset.page = number;
        canvas.dataset.rendered = "false";
        canvas.dataset.rendering = "false";

        label.textContent = `Page ${number}`;

        button.append(canvas, label);
        elements.thumbnailList.appendChild(button);

        button.addEventListener("click", () => {
            goToPage(number);
        });
    }

    // Render only thumbnails near the visible sidebar area.
    thumbnailObserver = new IntersectionObserver(entries => {
        entries.forEach(entry => {
            const canvas = entry.target;

            if (entry.isIntersecting) {
                if (
                    canvas.dataset.rendered === "false" &&
                    canvas.dataset.rendering === "false"
                ) {
                    renderThumbnail(canvas);
                }

            } else if (canvas.dataset.rendering === "true") {
                canvas.dataset.releasePending = "true";

            } else if (canvas.dataset.rendered === "true") {
                canvas.width = 0;
                canvas.height = 0;
                canvas.dataset.rendered = "false";
            }
        });
    }, {
        root: elements.thumbnailList,
        rootMargin: "150px 0px",
        threshold: 0
    });

    elements.thumbnailList
        .querySelectorAll("canvas")
        .forEach(canvas => {
            thumbnailObserver.observe(canvas);
        });

    elements.thumbnailStatus.textContent =
        `${pdf.numPages} pages`;

    updateActiveThumbnail();
}


/* =========================================
   RENDER ONE THUMBNAIL
========================================= */

async function renderThumbnail(canvas) {
    const number = Number(canvas.dataset.page);

    if (
        !number ||
        canvas.dataset.rendering === "true" ||
        canvas.dataset.rendered === "true"
    ) {
        return;
    }

    canvas.dataset.rendering = "true";

    try {
        const page = await pdf.getPage(number);

        const viewport = page.getViewport({
            scale: 0.2
        });

        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);

        await page.render({
            canvasContext: canvas.getContext("2d"),
            viewport
        }).promise;

        canvas.dataset.rendered = "true";

    } catch (error) {
        console.warn(
            `Thumbnail ${number} failed:`,
            error
        );

    } finally {
        canvas.dataset.rendering = "false";

        if (canvas.dataset.releasePending === "true") {
            canvas.width = 0;
            canvas.height = 0;

            canvas.dataset.rendered = "false";
            canvas.dataset.releasePending = "false";
        }
    }
}

function updateActiveThumbnail() {
    document.querySelectorAll(".thumbnail-item").forEach(item => {
        const active = Number(item.dataset.page) === currentPage;

        item.classList.toggle("active", active);

        if (active) {
            item.scrollIntoView({
                block: "nearest",
                behavior: "auto"
            });
        }
    });
}

/* =========================================
   BOOKMARKS
========================================= */

function getBookmarks() {
    return readStorage(documentStorageKey("bookmarks"), []);
}

function saveBookmarks(bookmarks) {
    saveStorage(documentStorageKey("bookmarks"), bookmarks);
}

function renderBookmarks() {
    const bookmarks = getBookmarks();

    elements.bookmarkList.replaceChildren();

    if (!bookmarks.length) {
        const message = document.createElement("p");
        message.className = "muted";
        message.textContent = "No bookmarks yet.";
        elements.bookmarkList.appendChild(message);
        return;
    }

    bookmarks.forEach(bookmark => {
        const item = document.createElement("div");
        item.className = "bookmark-item";

        const openButton = document.createElement("button");
        openButton.className = "bookmark-open";

        const title = document.createElement("strong");
        title.textContent = bookmark.name;

        const page = document.createElement("small");
        page.textContent = `Page ${bookmark.page}`;

        openButton.append(title, page);
        openButton.addEventListener("click", () => {
            goToPage(bookmark.page);
        });

        const deleteButton = document.createElement("button");
        deleteButton.className = "bookmark-delete";
        deleteButton.textContent = "×";
        deleteButton.setAttribute("aria-label", "Delete bookmark");

        deleteButton.addEventListener("click", () => {
            const updated = getBookmarks().filter(
                item => item.id !== bookmark.id
            );

            saveBookmarks(updated);
            renderBookmarks();
        });

        item.append(openButton, deleteButton);
        elements.bookmarkList.appendChild(item);
    });
}

$("addBookmarkBtn").addEventListener("click", () => {
    if (!pdf) return;

    const name = prompt(
        `Name this bookmark for page ${currentPage}:`,
        `Page ${currentPage}`
    );

    if (name === null) return;

    if (!name.trim()) {
        alert("Please enter a bookmark name.");
        return;
    }

    const bookmarks = getBookmarks();

    bookmarks.push({
        id: `${Date.now()}-${Math.random().toString(16).slice(2)}`,
        name: name.trim(),
        page: currentPage,
        createdAt: new Date().toISOString()
    });

    saveBookmarks(bookmarks);
    renderBookmarks();
});

/* =========================================
   RESIZE
========================================= */

window.addEventListener("resize", () => {
    clearTimeout(resizeTimer);

    resizeTimer = setTimeout(async () => {
        if (!pdf) return;

        await rerenderAtCurrentPage();
    }, 350);
});

/* =========================================
   INITIALIZATION
========================================= */


/* =========================================
   INITIALIZATION
========================================= */

async function initialize() {

    if (!documentId) {
        elements.loading.classList.add("hidden");
        elements.error.classList.remove("hidden");
        elements.error.textContent = "No PDF document was selected.";
        return;
    }

    try {
        if (!window.UploadedPdfDB) {
            throw new Error("Uploaded PDF storage is unavailable.");
        }

        // First check whether the document is stored in IndexedDB.
        const uploadedRecord =
            await window.UploadedPdfDB.getUploadedPdf(documentId);

        const isUploadedPdf = Boolean(uploadedRecord);

        let doc;

        if (isUploadedPdf) {
            // Create the document information used by the existing reader.
            doc = {
                id: uploadedRecord.id,
                title: uploadedRecord.name,
                category: "Uploaded PDF",
                type: "pdf"
            };

        } else {
            // Existing catalog document process.
            const response = await fetch("./data/documents.json");

            if (!response.ok) {
                throw new Error("Cannot load document configuration.");
            }

            const documents = await response.json();

            doc = documents.find(item => item.id === documentId);

            if (!doc) {
                throw new Error("PDF document not found.");
            }

            // Existing password protection check.
            const allowed =
                await window.DocumentAccess.requestAccess(doc);

            if (!allowed) {
                elements.loading.classList.add("hidden");
                elements.error.classList.remove("hidden");
                elements.error.textContent =
                    "Access denied. Correct password required.";

                return;
            }
        }

        elements.title.textContent = doc.title;

        if (isUploadedPdf) {
            // Uploaded PDFs use a local browser URL for downloading.
            elements.download.href =
                URL.createObjectURL(uploadedRecord.blob);

            elements.download.download = uploadedRecord.name;

            // Do not trigger the catalog password-protected download handler.
            delete elements.download.dataset.documentDownload;
            delete elements.download.dataset.documentId;

        } else {
            // Existing catalog download behaviour.
            elements.download.href = doc.file;
            elements.download.download = doc.file.split("/").pop();

            // Require password when downloading.
            elements.download.dataset.documentDownload = "";
            elements.download.dataset.documentId = doc.id;
        }

        rememberRecent(doc.id);
        loadSettings();

        let loadingTask;

        if (isUploadedPdf) {
            // Pass the PDF data directly to PDF.js.
            const pdfData = new Uint8Array(
                await uploadedRecord.blob.arrayBuffer()
            );

            loadingTask = pdfjsLib.getDocument({
                data: pdfData
            });

        } else {
            // Existing PDF loading configuration.
            loadingTask = pdfjsLib.getDocument({
                url: doc.file,
                disableRange: false,
                disableStream: true,
                disableAutoFetch: true,
                rangeChunkSize: 256 * 1024
            });
        }

        loadingTask.onProgress = ({ loaded, total }) => {
            if (total) {
                const percent = Math.round((loaded / total) * 100);

                elements.loading.textContent =
                    `Loading PDF... ${percent}%`;
            } else {
                elements.loading.textContent = "Loading PDF...";
            }
        };

        pdf = await loadingTask.promise;

        // Reset rendering progress for the newly opened document.
        renderedPageNumbers.clear();

        elements.totalPages.textContent = `/ ${pdf.numPages}`;

        updateRenderProgress();
        elements.pageInput.max = pdf.numPages;

        elements.loading.textContent =
            `Rendering ${pdf.numPages} pages...`;

        const saved = readStorage(PROGRESS_KEY, {})[doc.id];

        const savedPage = saved?.totalPages === pdf.numPages
            ? Math.max(1, Math.min(Number(saved.page) || 1, pdf.numPages))
            : 1;

        currentPage = savedPage;

        await renderAllPages();

        elements.loading.classList.add("hidden");

        goToPage(savedPage);

        renderBookmarks();

        // These are separate tasks so the reader can open
        // before the search index and thumbnails finish.
        buildSearchIndex().catch(error => {
            console.error("Search index failed:", error);
            elements.searchResults.textContent =
                "Unable to prepare PDF search.";
        });

        buildThumbnails().catch(error => {
            console.error("Thumbnail creation failed:", error);
            elements.thumbnailStatus.textContent =
                "Unable to create page previews.";
        });

    } catch (error) {
        console.error(error);

        elements.loading.classList.add("hidden");
        elements.error.classList.remove("hidden");
        elements.error.textContent =
            `Unable to open PDF: ${error.message}`;
    }
}


initialize();