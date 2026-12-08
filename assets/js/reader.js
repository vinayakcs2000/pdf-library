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
    searchInput: $("pdfSearch"),
    ocrButton: $("ocrCurrentPageBtn"),
    ocrStatus: $("ocrStatus"),
    searchResults: $("searchResults"),
    download: $("downloadBtn"),
    thumbnailList: $("thumbnailList"),
    thumbnailStatus: $("thumbnailStatus"),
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
let pageObserver = null;
let resizeTimer = null;
let rendering = false;
let currentQuery = "";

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

async function saveOcrPage(pageNumber, imageWidth, imageHeight, words) {
    const database = await openOcrDatabase();

    const record = {
        id: `${documentId}:${pageNumber}`,
        documentId,
        pageNumber,
        imageWidth,
        imageHeight,
        words,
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
   RUN OCR ON CURRENT PAGE
========================================= */

async function runOcrForCurrentPage() {
    if (!pdf || !elements.ocrButton) return;

    const pageNumber = currentPage;

    elements.ocrButton.disabled = true;

    try {
        elements.ocrStatus.textContent = "Checking saved OCR...";

        // Reuse previously recognised text if available.
        const savedOcr = await getOcrPage(pageNumber);

        if (savedOcr) {
            displayOcrText(pageNumber, savedOcr);

            await buildSearchIndex();

            elements.ocrStatus.textContent = "OCR already available";
            return;
        }

        elements.ocrStatus.textContent = "Loading OCR library...";

        // Load Tesseract only when the user clicks the OCR button.
        const { createWorker } = await import(
            "https://cdn.jsdelivr.net/npm/tesseract.js@6/+esm"
        );

        const worker = await createWorker("eng");

        try {
            elements.ocrStatus.textContent = "Preparing page image...";

            const page = await pdf.getPage(pageNumber);

            // Render at 2x resolution for better recognition.
            const ocrScale = 2;
            const viewport = page.getViewport({
                scale: ocrScale
            });

            const canvas = document.createElement("canvas");

            canvas.width = Math.ceil(viewport.width);
            canvas.height = Math.ceil(viewport.height);

            const context = canvas.getContext("2d");

            await page.render({
                canvasContext: context,
                viewport
            }).promise;

            elements.ocrStatus.textContent = "Recognising text...";

            // Request detailed OCR blocks, including word positions.
            const result = await worker.recognize(
                canvas,
                {},
                { blocks: true }
            );

            // Tesseract may return words inside blocks rather than
            // directly inside result.data.words.
            const recognisedWords = result.data.words ||
                (result.data.blocks || []).flatMap(block =>
                    (block.paragraphs || []).flatMap(paragraph =>
                        (paragraph.lines || []).flatMap(line =>
                            line.words || []
                        )
                    )
                );

            console.log("OCR recognised text:", result.data.text);
            console.log("OCR recognised words:", recognisedWords);

            const words = recognisedWords
                .filter(word =>
                    word.text &&
                    word.text.trim() &&
                    word.bbox
                )
                .map(word => ({
                    text: word.text,
                    x0: word.bbox.x0,
                    y0: word.bbox.y0,
                    x1: word.bbox.x1,
                    y1: word.bbox.y1,
                    confidence: word.confidence
                }));

            if (!words.length) {
                elements.ocrStatus.textContent =
                    "No text detected on this page.";

                return;
            }

            // Save OCR text and its original image dimensions.
            const ocrData = await saveOcrPage(
                pageNumber,
                canvas.width,
                canvas.height,
                words
            );

            // Display selectable OCR text over the PDF.
            displayOcrText(pageNumber, ocrData);

            // Include OCR text in the existing PDF search.
            await buildSearchIndex();

            elements.ocrStatus.textContent =
                `OCR complete: ${words.length} words`;

        } finally {
            await worker.terminate();
        }

    } catch (error) {
        console.error("OCR failed:", error);

        elements.ocrStatus.textContent =
            "OCR failed. Please try again.";

    } finally {
        elements.ocrButton.disabled = false;
    }
}

elements.ocrButton?.addEventListener(
    "click",
    runOcrForCurrentPage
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
        rendered: false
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

    // Remove previously displayed OCR words.
    textLayer.querySelectorAll(".ocr-word").forEach(word => {
        word.remove();
    });

    ocrData.words.forEach(word => {
        if (!word.text || !word.text.trim()) return;

        const left =
            (word.x0 / ocrData.imageWidth) * textLayer.clientWidth;

        const top =
            (word.y0 / ocrData.imageHeight) * textLayer.clientHeight;

        const width =
            ((word.x1 - word.x0) / ocrData.imageWidth) *
            textLayer.clientWidth;

        const height =
            ((word.y1 - word.y0) / ocrData.imageHeight) *
            textLayer.clientHeight;

        const span = document.createElement("span");

        span.className = "ocr-word";
        span.textContent = word.text;

        span.style.left = `${left}px`;
        span.style.top = `${top}px`;
        span.style.width = `${Math.max(width, 1)}px`;
        span.style.height = `${Math.max(height, 1)}px`;
        span.style.fontSize = `${Math.max(height, 1)}px`;
        span.style.lineHeight = "1";

        textLayer.appendChild(span);
    });
}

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

function applySearchHighlights(query) {
    clearSearchHighlights();

    if (!query) return;

    currentQuery = query;

    const ranges = [];
    const fallbackNodes = [];

    pageElements.forEach(pageData => {
        const walker = document.createTreeWalker(
            pageData.textLayer,
            NodeFilter.SHOW_TEXT
        );

        let node;

        while ((node = walker.nextNode())) {
            const text = node.textContent || "";
            const lowerText = text.toLowerCase();
            let position = 0;

            while (
                (position = lowerText.indexOf(query, position)) !== -1
            ) {
                const range = document.createRange();

                range.setStart(node, position);
                range.setEnd(node, position + query.length);

                ranges.push(range);
                position += query.length;
            }

            if (lowerText.includes(query)) {
                fallbackNodes.push(node.parentElement);
            }
        }
    });

    if (window.CSS?.highlights && window.Highlight) {
        CSS.highlights.set(
            "pdf-search-highlight",
            new Highlight(...ranges)
        );
    } else {
        fallbackNodes.forEach(node => {
            node?.classList.add("pdf-search-fallback");
        });
    }
}

/* =========================================
   RENDER ONE PDF PAGE
========================================= */

async function renderPage(pageNumber) {
    const page = await pdf.getPage(pageNumber);
    const pageData = pageElements.get(pageNumber);

    if (!pageData) return;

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

    if (currentQuery) {
        applySearchHighlights(currentQuery);
    }
}

/* =========================================
   RENDER ALL PAGES
========================================= */

async function renderAllPages() {
    if (!pdf || rendering) return;

    rendering = true;

    try {
        elements.pages.replaceChildren();
        pageElements.clear();

        if (pageObserver) {
            pageObserver.disconnect();
        }

        for (let number = 1; number <= pdf.numPages; number++) {
            createPageElement(number);
        }

        for (let number = 1; number <= pdf.numPages; number++) {
            await renderPage(number);
        }

        observePages();
        applyViewMode();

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
    if (pageObserver) {
        pageObserver.disconnect();
    }

    pageObserver = new IntersectionObserver(entries => {
        const visible = entries
            .filter(entry => entry.isIntersecting)
            .sort((a, b) => b.intersectionRatio - a.intersectionRatio);

        if (!visible.length) return;

        const pageNumber = Number(
            visible[0].target.dataset.page
        );

        if (pageNumber !== currentPage) {
            currentPage = pageNumber;

            if (viewMode === "single") {
                applyViewMode();
            }

            saveProgress();
        }
    }, {
        root: elements.viewport,
        threshold: [0.25, 0.5, 0.75]
    });

    pageElements.forEach(data => {
        pageObserver.observe(data.wrapper);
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
                snippet: item.text.slice(start, end).trim()
            });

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
   PAGE THUMBNAILS
========================================= */

async function buildThumbnails() {
    elements.thumbnailStatus.textContent =
        `Creating ${pdf.numPages} page previews...`;

    elements.thumbnailList.replaceChildren();

    for (let number = 1; number <= pdf.numPages; number++) {
        const button = document.createElement("button");
        button.className = "thumbnail-item";
        button.dataset.page = number;

        const canvas = document.createElement("canvas");
        const label = document.createElement("span");

        label.textContent = `Page ${number}`;

        button.append(canvas, label);
        elements.thumbnailList.appendChild(button);

        button.addEventListener("click", () => {
            goToPage(number);
        });

        try {
            const page = await pdf.getPage(number);
            const viewport = page.getViewport({ scale: 0.2 });

            canvas.width = Math.ceil(viewport.width);
            canvas.height = Math.ceil(viewport.height);

            await page.render({
                canvasContext: canvas.getContext("2d"),
                viewport
            }).promise;

        } catch (error) {
            console.warn(`Thumbnail ${number} failed:`, error);
        }
    }

    elements.thumbnailStatus.textContent =
        `${pdf.numPages} pages`;
    updateActiveThumbnail();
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

async function initialize() {

    if (!documentId) {
        elements.loading.classList.add("hidden");
        elements.error.classList.remove("hidden");
        elements.error.textContent = "No PDF document was selected.";
        return;
    }

    try {
        const response = await fetch("./data/documents.json");

        if (!response.ok) {
            throw new Error("Cannot load document configuration.");
        }

        const documents = await response.json();

        // Find the selected document
        const doc = documents.find(item => item.id === documentId);

        if (!doc) {
            throw new Error("PDF document not found.");
        }

        // Check password before loading PDF
        const allowed = await window.DocumentAccess.requestAccess(doc);

        if (!allowed) {
            elements.loading.classList.add("hidden");
            elements.error.classList.remove("hidden");
            elements.error.textContent =
                "Access denied. Correct password required.";

            return;
        }

        elements.title.textContent = doc.title;
        elements.download.href = doc.file;
        elements.download.download = doc.file.split("/").pop();

        // Require password when downloading
        elements.download.dataset.documentDownload = "";
        elements.download.dataset.documentId = doc.id;
        


        
        rememberRecent(doc.id);
        loadSettings();

        const loadingTask = pdfjsLib.getDocument({
            url: doc.file
        });

        pdf = await loadingTask.promise;

        elements.totalPages.textContent = `/ ${pdf.numPages}`;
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