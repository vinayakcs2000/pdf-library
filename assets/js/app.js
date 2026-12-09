
const DOCUMENTS_URL = "./data/documents.json";

const pdfGrid = document.getElementById("pdfGrid");
const searchInput = document.getElementById("searchInput");
const categoryFilters = document.getElementById("categoryFilters");
const sortSelect = document.getElementById("sortSelect");

const totalPDFs = document.getElementById("totalPDFs");
const recentCount = document.getElementById("recentCount");
const completedCount = document.getElementById("completedCount");

let documents = [];
let activeCategory = "All";
let searchTerm = "";

const typeDetails = {
    pdf: { label: "PDF", icon: "📕" },
    doc: { label: "Word", icon: "📝" },
    docx: { label: "Word", icon: "📝" },
    xls: { label: "Excel", icon: "📊" },
    xlsx: { label: "Excel", icon: "📊" },
    ppt: { label: "PowerPoint", icon: "📽️" },
    pptx: { label: "PowerPoint", icon: "📽️" },
    txt: { label: "Text", icon: "📄" },
    csv: { label: "CSV", icon: "📊" },
    json: { label: "JSON", icon: "📋" },
    zip: { label: "ZIP", icon: "🗜️" },
    image: { label: "Image", icon: "🖼️" }
};

function escapeHTML(value = "") {
    return String(value).replace(/[&<>"']/g, character => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#039;"
    })[character]);
}

function getDocumentType(document) {
    if (document.type) {
        return document.type.toLowerCase();
    }

    const extension = document.file.split(".").pop().toLowerCase();
    return extension || "file";
}

function getPreviewUrl(document) {
    if (getDocumentType(document) === "pdf") {
        return `reader.html?id=${encodeURIComponent(document.id)}`;
    }

    return `preview.html?id=${encodeURIComponent(document.id)}`;
}

function getRecentDocuments() {
    try {
        return JSON.parse(localStorage.getItem("pdf-library-recent") || "[]");
    } catch {
        return [];
    }
}

function getReadingProgress() {
    try {
        return JSON.parse(localStorage.getItem("pdf-library-progress") || "{}");
    } catch {
        return {};
    }
}

function updateStatistics() {
    const recent = getRecentDocuments();
    const progress = getReadingProgress();

    if (totalPDFs) {
        totalPDFs.textContent = documents.length;
    }

    if (recentCount) {
        recentCount.textContent = recent.length;
    }

    if (completedCount) {
        completedCount.textContent = Object.values(progress)
            .filter(value => {
                const percentage =
                    typeof value === "number"
                        ? value
                        : Number(value?.percentage ?? value?.progress ?? 0);

                return percentage >= 95;
            }).length;
    }
}

function renderCategoryFilters() {
    if (!categoryFilters) return;

    const categories = [
        "All",
        ...new Set(documents.map(document => document.category).filter(Boolean))
    ];

    categoryFilters.innerHTML = categories.map(category => `
        <button
            type="button"
            class="category-filter-btn ${category === activeCategory ? "active" : ""}"
            data-category="${escapeHTML(category)}"
        >
            ${escapeHTML(category)}
        </button>
    `).join("");

    categoryFilters.querySelectorAll("[data-category]").forEach(button => {
        button.addEventListener("click", () => {
            activeCategory = button.dataset.category;
            renderCategoryFilters();
            renderDocuments();
        });
    });
}

function createDocumentCard(document) {
    const type = getDocumentType(document);
    const details = typeDetails[type] || {
        label: type.toUpperCase(),
        icon: "📁"
    };

    const canPreview = document.preview !== false;
    const canDownload = document.download !== false;
    const previewUrl = getPreviewUrl(document);

    const previewButton = canPreview
        ? `<a class="read-btn" href="${escapeHTML(previewUrl)}">
                Preview
           </a>`
        : "";

    const figmaViewButton = type === "pdf" && canPreview
    ? `<a
        class="figma-view-btn"
        href="figmaview.html?id=${encodeURIComponent(document.id)}"
        >
        Figma View
        </a>`
    : "";

    const downloadButton = canDownload
    ? `<a
        href="${escapeHTML(document.file)}"
        class="download-btn"
        data-document-download
        data-document-id="${escapeHTML(document.id)}"
        download
        >
        Download
    </a>`
    : "";

    return `
        <article class="pdf-card document-card">
            <div class="pdf-cover document-cover">
                <span class="document-icon">${details.icon}</span>
                <span class="document-type-badge">${escapeHTML(details.label)}</span>
            </div>

            <div class="pdf-card-content">
                <span class="pdf-category">
                    ${escapeHTML(document.category || "Uncategorized")}
                </span>

                <h3>${escapeHTML(document.title)}</h3>

                <p>${escapeHTML(document.description || "")}</p>

                <div class="pdf-meta">
                    <span>${escapeHTML(details.label)}</span>
                </div>

                <div class="document-actions">
                    ${previewButton}
                    ${downloadButton}
                    ${figmaViewButton}
                </div>
            </div>
        </article>
    `;
}

function renderDocuments() {
    if (!pdfGrid) return;

    let filteredDocuments = [...documents];

    if (activeCategory !== "All") {
        filteredDocuments = filteredDocuments.filter(
            document => document.category === activeCategory
        );
    }

    if (searchTerm) {
        filteredDocuments = filteredDocuments.filter(document => {
            const searchableText = [
                document.title,
                document.description,
                document.category,
                getDocumentType(document)
            ].join(" ").toLowerCase();

            return searchableText.includes(searchTerm);
        });
    }

    const sortValue = sortSelect?.value || "default";

    if (sortValue === "title") {
        filteredDocuments.sort((a, b) =>
            a.title.localeCompare(b.title)
        );
    } else if (sortValue === "category") {
        filteredDocuments.sort((a, b) =>
            (a.category || "").localeCompare(b.category || "")
        );
    }

    pdfGrid.innerHTML = filteredDocuments.length
        ? filteredDocuments.map(createDocumentCard).join("")
        : `<p class="empty-message">No documents found.</p>`;
}

async function initializeLibrary() {
    try {
        const response = await fetch(DOCUMENTS_URL);

        if (!response.ok) {
            throw new Error(`Could not load documents.json (${response.status})`);
        }

        documents = await response.json();

        updateStatistics();
        renderCategoryFilters();
        renderDocuments();
    } catch (error) {
        console.error("Document library error:", error);

        if (pdfGrid) {
            pdfGrid.innerHTML = `
                <p class="empty-message">
                    Unable to load documents. Please check data/documents.json
                    and make sure the local server is running.
                </p>
            `;
        }
    }
}

searchInput?.addEventListener("input", event => {
    searchTerm = event.target.value.trim().toLowerCase();
    renderDocuments();
});

sortSelect?.addEventListener("change", renderDocuments);

initializeLibrary();
