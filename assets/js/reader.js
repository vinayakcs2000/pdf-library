
import {
    PDFJS_URL,
    PDFJS_WORKER_URL,
    THEME_KEY,
    PROGRESS_KEY,
    RECENT_KEY
} from "./config.js";

const pdfjsLib = await import(PDFJS_URL);

pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER_URL;

const params = new URLSearchParams(location.search);
const documentId = params.get("id");

const elements = {
    title: document.getElementById("documentTitle"),
    status: document.getElementById("pageStatus"),
    viewport: document.getElementById("pdfViewport"),
    pages: document.getElementById("pdfPagesContainer"),
    loading: document.getElementById("pdfLoading"),
    error: document.getElementById("readerError"),
    pageInput: document.getElementById("pageInput"),
    totalPages: document.getElementById("totalPages"),
    zoomValue: document.getElementById("zoomValue"),
    progressBar: document.getElementById("progressBar"),
    progressText: document.getElementById("progressText"),
    searchInput: document.getElementById("pdfSearch"),
    searchResults: document.getElementById("searchResults"),
    download: document.getElementById("downloadBtn")
};

let pdf = null;
let currentPage = 1;
let zoom = 1;

let pageElements = new Map();
let searchIndex = [];

let pageObserver = null;
let resizeTimer = null;
let rendering = false;

// ==============================
// STORAGE
// ==============================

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

// ==============================
// THEME
// ==============================

function setTheme() {
    const theme = localStorage.getItem(THEME_KEY) || "light";

    document.documentElement.dataset.theme = theme;

    document.getElementById("themeToggle").textContent =
        theme === "dark" ? "☀" : "☾";
}

document.getElementById("themeToggle").addEventListener("click", () => {
    const current = document.documentElement.dataset.theme;

    localStorage.setItem(
        THEME_KEY,
        current === "dark" ? "light" : "dark"
    );

    setTheme();
});

// ==============================
// RECENT DOCUMENTS
// ==============================

function rememberRecent(id) {
    let recent = readStorage(RECENT_KEY, []);

    recent = [
        id,
        ...recent.filter(item => item !== id)
    ].slice(0, 20);

    saveStorage(RECENT_KEY, recent);
}

// ==============================
// READING PROGRESS
// ==============================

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
    const percent = Math.round(
        (currentPage / pdf.numPages) * 100
    );

    elements.progressBar.style.width = `${percent}%`;

    elements.progressText.textContent =
        `${percent}% completed`;

    elements.status.textContent =
        `Page ${currentPage} of ${pdf.numPages}`;

    elements.pageInput.value = currentPage;
}

// ==============================
// CREATE PAGE ELEMENT
// ==============================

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

    pageElements.set(pageNumber, {
        wrapper,
        canvas,
        textLayer,
        rendered: false
    });

    return pageElements.get(pageNumber);
}

// ==============================
// RENDER ONE PAGE
// ==============================

async function renderPage(pageNumber) {
    const page = await pdf.getPage(pageNumber);

    const pageData = pageElements.get(pageNumber);

    if (!pageData) return;

    const { wrapper, canvas, textLayer } = pageData;

    const baseViewport = page.getViewport({ scale: 1 });

    const availableWidth = Math.max(
        200,
        elements.viewport.clientWidth - 50
    );

    const fitScale = Math.min(
        availableWidth / baseViewport.width,
        1.5
    );

    const scale = fitScale * zoom;

    const viewport = page.getViewport({ scale });

    const outputScale = Math.min(
        window.devicePixelRatio || 1,
        2
    );

    // Set page dimensions

    wrapper.style.width = `${viewport.width}px`;
    wrapper.style.height = `${viewport.height}px`;

    // Render canvas

    canvas.width = Math.floor(
        viewport.width * outputScale
    );

    canvas.height = Math.floor(
        viewport.height * outputScale
    );

    canvas.style.width = `${viewport.width}px`;
    canvas.style.height = `${viewport.height}px`;

    const ctx = canvas.getContext("2d");

    await page.render({
        canvasContext: ctx,
        viewport,
        transform: outputScale !== 1
            ? [
                outputScale,
                0,
                0,
                outputScale,
                0,
                0
            ]
            : null
    }).promise;

    // Render selectable text layer

    textLayer.replaceChildren();

    textLayer.style.width = `${viewport.width}px`;
    textLayer.style.height = `${viewport.height}px`;

    const textContent = await page.getTextContent();

    const textLayerTask = new pdfjsLib.TextLayer({
        textContentSource: textContent,
        container: textLayer,
        viewport
    });

    await textLayerTask.render();

    pageData.rendered = true;
}

// ==============================
// RENDER ALL PAGES
// ==============================

async function renderAllPages() {
    if (!pdf || rendering) return;

    rendering = true;

    try {
        elements.pages.replaceChildren();
        pageElements.clear();

        // Create page containers first

        for (
            let pageNumber = 1;
            pageNumber <= pdf.numPages;
            pageNumber++
        ) {
            createPageElement(pageNumber);
        }

        // Render pages one by one

        for (
            let pageNumber = 1;
            pageNumber <= pdf.numPages;
            pageNumber++
        ) {
            await renderPage(pageNumber);
        }

        observePages();

    } catch (error) {
        console.error("Page rendering failed:", error);

        elements.error.classList.remove("hidden");
        elements.error.textContent =
            "Unable to render PDF pages. Please try again.";

    } finally {
        rendering = false;
    }
}

// ==============================
// OBSERVE VISIBLE PAGES
// ==============================

function observePages() {
    if (pageObserver) {
        pageObserver.disconnect();
    }

    pageObserver = new IntersectionObserver(entries => {
        const visiblePages = entries
            .filter(entry => entry.isIntersecting)
            .sort((a, b) =>
                b.intersectionRatio - a.intersectionRatio
            );

        if (visiblePages.length > 0) {
            currentPage = Number(
                visiblePages[0].target.dataset.page
            );

            saveProgress();
        }

    }, {
        root: elements.viewport,
        threshold: [0.25, 0.5, 0.75]
    });

    document.querySelectorAll(".pdf-page").forEach(page => {
        pageObserver.observe(page);
    });
}

// ==============================
// PAGE NAVIGATION
// ==============================

function goToPage(number) {
    if (!pdf) return;

    const pageNumber = Math.max(
        1,
        Math.min(pdf.numPages, Number(number) || 1)
    );

    const page = pageElements.get(pageNumber);

    if (!page) return;

    page.wrapper.scrollIntoView({
        behavior: "smooth",
        block: "start"
    });

    currentPage = pageNumber;
    saveProgress();
}

document.getElementById("prevPage").addEventListener("click", () => {
    goToPage(currentPage - 1);
});

document.getElementById("nextPage").addEventListener("click", () => {
    goToPage(currentPage + 1);
});

elements.pageInput.addEventListener("change", () => {
    goToPage(elements.pageInput.value);
});

// ==============================
// ZOOM
// ==============================

async function changeZoom(value) {
    zoom = Math.max(0.5, Math.min(zoom + value, 3));

    elements.zoomValue.textContent =
        `${Math.round(zoom * 100)}%`;

    await renderAllPages();

    const page = pageElements.get(currentPage);

    page?.wrapper.scrollIntoView({
        behavior: "instant",
        block: "start"
    });
}

document.getElementById("zoomIn").addEventListener("click", () => {
    changeZoom(0.15);
});

document.getElementById("zoomOut").addEventListener("click", () => {
    changeZoom(-0.15);
});

// ==============================
// FULL SCREEN
// ==============================

document.getElementById("fullscreenBtn").addEventListener("click", () => {
    const viewer = document.querySelector(".viewer-area");

    if (!document.fullscreenElement) {
        viewer.requestFullscreen?.();
    } else {
        document.exitFullscreen?.();
    }
});

// ==============================
// SEARCH INDEX
// ==============================

async function buildSearchIndex() {
    elements.searchResults.textContent =
        "Preparing PDF search...";

    searchIndex = [];

    for (
        let pageNumber = 1;
        pageNumber <= pdf.numPages;
        pageNumber++
    ) {
        const page = await pdf.getPage(pageNumber);

        const content = await page.getTextContent();

        const text = content.items
            .map(item => item.str || "")
            .join(" ");

        searchIndex.push({
            page: pageNumber,
            text
        });
    }

    elements.searchResults.textContent =
        "Search is ready. Enter a word or phrase.";
}

// ==============================
// SEARCH PDF
// ==============================

function searchPDF() {
    const query = elements.searchInput.value
        .trim()
        .toLowerCase();

    elements.searchResults.replaceChildren();

    if (!query) {
        elements.searchResults.textContent =
            "Enter a word or phrase.";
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

    if (matches.length === 0) {
        elements.searchResults.textContent =
            "No matches found.";
        return;
    }

    const heading = document.createElement("p");

    heading.className = "muted";

    heading.textContent =
        `${matches.length} matching result(s)`;

    elements.searchResults.appendChild(heading);

    matches.forEach(match => {
        const button = document.createElement("button");

        button.className = "search-result";

        const pageLabel = document.createElement("strong");

        pageLabel.textContent =
            `Page ${match.page}`;

        const snippet = document.createElement("span");

        snippet.textContent = match.snippet;

        button.append(pageLabel, snippet);

        button.addEventListener("click", () => {
            goToPage(match.page);
        });

        elements.searchResults.appendChild(button);
    });
}

document.getElementById("searchBtn").addEventListener("click", searchPDF);

elements.searchInput.addEventListener("keydown", event => {
    if (event.key === "Enter") {
        searchPDF();
    }
});

// ==============================
// RESIZE
// ==============================

window.addEventListener("resize", () => {
    clearTimeout(resizeTimer);

    resizeTimer = setTimeout(async () => {
        if (!pdf) return;

        await renderAllPages();

        const page = pageElements.get(currentPage);

        page?.wrapper.scrollIntoView({
            behavior: "instant",
            block: "start"
        });

    }, 300);
});

// ==============================
// INITIALIZATION
// ==============================

async function initialize() {
    setTheme();

    if (!documentId) {
        elements.loading.classList.add("hidden");
        elements.error.classList.remove("hidden");
        elements.error.textContent =
            "No PDF document was selected.";
        return;
    }

    try {
        const response = await fetch("./data/pdfs.json");

        if (!response.ok) {
            throw new Error("Cannot load PDF configuration.");
        }

        const documents = await response.json();

        const doc = documents.find(
            item => item.id === documentId
        );

        if (!doc) {
            throw new Error("PDF document not found.");
        }

        elements.title.textContent = doc.title;

        elements.download.href = doc.file;

        elements.download.download =
            doc.file.split("/").pop();

        rememberRecent(doc.id);

        const loadingTask = pdfjsLib.getDocument({
            url: doc.file
        });

        pdf = await loadingTask.promise;

        elements.totalPages.textContent =
            `/ ${pdf.numPages}`;

        elements.pageInput.max = pdf.numPages;

        elements.loading.textContent =
            `Rendering ${pdf.numPages} pages...`;

        const saved = readStorage(PROGRESS_KEY, {})[doc.id];

        const savedPage =
            saved?.totalPages === pdf.numPages
                ? Math.max(1, Math.min(saved.page, pdf.numPages))
                : 1;

        // Render every page

        await renderAllPages();

        elements.loading.classList.add("hidden");

        // Restore previous reading position

        goToPage(savedPage);

        // Build text search index

        buildSearchIndex().catch(error => {
            console.error(error);

            elements.searchResults.textContent =
                "Unable to prepare PDF search.";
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
