
import {
    THEME_KEY,
    PROGRESS_KEY,
    RECENT_KEY
} from "./config.js";

const pdfGrid = document.getElementById("pdfGrid");
const searchInput = document.getElementById("searchInput");
const categoryFilters = document.getElementById("categoryFilters");
const sortSelect = document.getElementById("sortSelect");

let documents = [];
let activeCategory = "All";

function getStorage(key, fallback = {}) {
    try {
        return JSON.parse(localStorage.getItem(key)) ?? fallback;
    } catch {
        return fallback;
    }
}

function setTheme() {
    const savedTheme = localStorage.getItem(THEME_KEY);
    const theme = savedTheme || "light";

    document.documentElement.dataset.theme = theme;

    const button = document.getElementById("themeToggle");
    button.textContent = theme === "dark" ? "☀" : "☾";
}

document.getElementById("themeToggle").addEventListener("click", () => {
    const current = document.documentElement.dataset.theme;
    const next = current === "dark" ? "light" : "dark";

    localStorage.setItem(THEME_KEY, next);
    setTheme();
});

function createCategories() {
    const categories = [
        "All",
        ...new Set(documents.map(doc => doc.category).filter(Boolean))
    ];

    categoryFilters.innerHTML = "";

    categories.forEach(category => {
        const button = document.createElement("button");

        button.className = "filter-btn";
        button.textContent = category;
        button.dataset.category = category;

        if (category === activeCategory) {
            button.classList.add("active");
        }

        button.addEventListener("click", () => {
            activeCategory = category;

            categoryFilters.querySelectorAll("button").forEach(btn => {
                btn.classList.toggle(
                    "active",
                    btn.dataset.category === category
                );
            });

            renderDocuments();
        });

        categoryFilters.appendChild(button);
    });
}

function createCard(doc) {
    const progress = getStorage(PROGRESS_KEY, {});
    const recent = getStorage(RECENT_KEY, []);
    const saved = progress[doc.id];

    const completed = saved?.totalPages > 0 &&
        saved.page >= saved.totalPages;

    const percent = saved?.totalPages
        ? Math.round((saved.page / saved.totalPages) * 100)
        : 0;

    const card = document.createElement("article");
    card.className = "pdf-card";

    const cover = document.createElement("div");
    cover.className = "pdf-cover";

    const icon = document.createElement("div");
    icon.className = "pdf-cover-icon";
    icon.textContent = "PDF";

    const category = document.createElement("span");
    category.className = "pdf-category";
    category.textContent = doc.category || "General";

    cover.append(icon, category);

    const content = document.createElement("div");
    content.className = "pdf-card-content";

    const title = document.createElement("h3");
    title.textContent = doc.title;

    const description = document.createElement("p");
    description.textContent = doc.description || "";

    const meta = document.createElement("div");
    meta.className = "pdf-meta";

    const status = document.createElement("span");
    status.textContent = completed
        ? "Completed"
        : percent > 0 ? `${percent}% read` : "Not started";

    const readButton = document.createElement("a");
    readButton.className = "read-btn";
    readButton.textContent = completed ? "Read again →" : "Open document →";
    readButton.href = `reader.html?id=${encodeURIComponent(doc.id)}`;

    meta.append(status);

    content.append(title, description, meta, readButton);
    card.append(cover, content);

    return card;
}

function renderDocuments() {
    const query = searchInput.value.trim().toLowerCase();

    let filtered = documents.filter(doc => {
        const matchesCategory =
            activeCategory === "All" ||
            doc.category === activeCategory;

        const matchesSearch = [
            doc.title,
            doc.description,
            doc.category
        ].join(" ").toLowerCase().includes(query);

        return matchesCategory && matchesSearch;
    });

    if (sortSelect.value === "title") {
        filtered.sort((a, b) => a.title.localeCompare(b.title));
    } else {
        const recent = getStorage(RECENT_KEY, []);

        filtered.sort((a, b) => {
            return recent.indexOf(a.id) - recent.indexOf(b.id);
        });
    }

    pdfGrid.replaceChildren();

    filtered.forEach(doc => {
        pdfGrid.appendChild(createCard(doc));
    });

    document.getElementById("emptyState")
        .classList.toggle("hidden", filtered.length !== 0);

    document.getElementById("totalPDFs").textContent =
        documents.length;
}

function updateStats() {
    const progress = getStorage(PROGRESS_KEY, {});
    const recent = getStorage(RECENT_KEY, []);

    const completed = documents.filter(doc => {
        const item = progress[doc.id];
        return item?.totalPages > 0 &&
            item.page >= item.totalPages;
    }).length;

    document.getElementById("recentCount").textContent =
        recent.filter(id => documents.some(doc => doc.id === id)).length;

    document.getElementById("completedCount").textContent =
        completed;
}

async function initialize() {
    setTheme();

    try {
        const response = await fetch("./data/pdfs.json");

        if (!response.ok) {
            throw new Error("Unable to load PDF configuration.");
        }

        documents = await response.json();

        if (!Array.isArray(documents)) {
            throw new Error("PDF configuration must be an array.");
        }

        createCategories();
        renderDocuments();
        updateStats();

    } catch (error) {
        console.error(error);

        pdfGrid.textContent =
            "Unable to load documents. Please check data/pdfs.json.";
    }
}

searchInput.addEventListener("input", renderDocuments);
sortSelect.addEventListener("change", renderDocuments);

initialize();
