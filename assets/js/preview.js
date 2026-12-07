
const DOCUMENTS_URL = "./data/documents.json";

const documentTitle = document.getElementById("documentTitle");
const documentContent = document.getElementById("documentContent");
const downloadBtn = document.getElementById("downloadBtn");

const params = new URLSearchParams(window.location.search);
const documentId = params.get("id");

async function loadDocument() {
    try {
        if (!documentId) {
            throw new Error("Document ID is missing.");
        }

        const response = await fetch(DOCUMENTS_URL);

        if (!response.ok) {
            throw new Error("Unable to load documents.json");
        }

        const documents = await response.json();

        const documentData = documents.find(
            item => item.id === documentId
        );

        if (!documentData) {
            throw new Error("Document not found.");
        }

        // Check password before loading the document
        const allowed = await window.DocumentAccess.requestAccess(documentData);

        if (!allowed) {
            documentContent.innerHTML = `
                <div class="error-message">
                    <h2>Access denied</h2>
                    <p>You need the correct password to view this document.</p>
                </div>
            `;

            return;
        }

        const type = String(documentData.type || "").toLowerCase();

        documentTitle.textContent = documentData.title;
        document.title = documentData.title;

        const fileUrl = new URL(
            documentData.file,
            window.location.href
        ).href;

        downloadBtn.href = fileUrl;
        downloadBtn.download = documentData.file.split("/").pop();

        downloadBtn.dataset.documentDownload = "";
        downloadBtn.dataset.documentId = documentData.id;

        const fileResponse = await fetch(fileUrl);

        if (!fileResponse.ok) {
            throw new Error("Unable to retrieve the document file.");
        }

        const arrayBuffer = await fileResponse.arrayBuffer();

        switch (type) {
            case "docx":
                await previewDOCX(arrayBuffer);
                break;

            case "xlsx":
            case "xls":
                previewExcel(arrayBuffer);
                break;

            case "txt":
                previewText(arrayBuffer);
                break;

            case "csv":
                previewCSV(arrayBuffer);
                break;

            case "json":
                previewJSON(arrayBuffer);
                break;

            case "jpg":
            case "jpeg":
            case "png":
            case "gif":
            case "webp":
            case "svg":
                previewImage(fileUrl);
                break;

            case "zip":
                await previewZIP(arrayBuffer);
                break;

            default:
                throw new Error(
                    `Preview is not supported for ${type || "this file type"}.`
                );
        }

    } catch (error) {
        console.error(error);

        documentContent.innerHTML = `
            <div class="error-message">
                <h2>Unable to preview document</h2>
                <p>${escapeHTML(error.message)}</p>
            </div>
        `;
    }
}

// DOCX PREVIEW
async function previewDOCX(arrayBuffer) {
    if (typeof mammoth === "undefined") {
        throw new Error("Mammoth.js library is not loaded.");
    }

    const result = await mammoth.convertToHtml({
        arrayBuffer
    });

    documentContent.innerHTML = result.value;

    if (result.messages.length) {
        console.warn("DOCX conversion messages:", result.messages);
    }
}

// EXCEL PREVIEW
function previewExcel(arrayBuffer) {
    if (typeof XLSX === "undefined") {
        throw new Error("SheetJS library is not loaded.");
    }

    const workbook = XLSX.read(arrayBuffer, {
        type: "array"
    });

    documentContent.innerHTML = "";

    const tabs = document.createElement("div");
    tabs.className = "sheet-tabs";

    const tableContainer = document.createElement("div");
    tableContainer.className = "excel-table";

    documentContent.appendChild(tabs);
    documentContent.appendChild(tableContainer);

    function showSheet(sheetName) {
        const worksheet = workbook.Sheets[sheetName];

        tabs.querySelectorAll("button").forEach(button => {
            button.classList.toggle(
                "active",
                button.dataset.sheet === sheetName
            );
        });

        tableContainer.replaceChildren(
            XLSX.utils.sheet_to_html(worksheet)
                ? createHTMLFragment(
                    XLSX.utils.sheet_to_html(worksheet)
                )
                : document.createTextNode("No data found.")
        );
    }

    workbook.SheetNames.forEach(sheetName => {
        const button = document.createElement("button");

        button.textContent = sheetName;
        button.dataset.sheet = sheetName;

        button.addEventListener("click", () => {
            showSheet(sheetName);
        });

        tabs.appendChild(button);
    });

    if (workbook.SheetNames.length) {
        showSheet(workbook.SheetNames[0]);
    }
}

// TEXT PREVIEW
function previewText(arrayBuffer) {
    const text = new TextDecoder("utf-8").decode(arrayBuffer);

    const pre = document.createElement("pre");
    pre.className = "text-preview";
    pre.textContent = text;

    documentContent.replaceChildren(pre);
}

// CSV PREVIEW
function previewCSV(arrayBuffer) {
    const text = new TextDecoder("utf-8").decode(arrayBuffer);

    const rows = parseCSV(text);

    renderTable(rows);
}

// JSON PREVIEW
function previewJSON(arrayBuffer) {
    const text = new TextDecoder("utf-8").decode(arrayBuffer);

    const json = JSON.parse(text);

    const pre = document.createElement("pre");
    pre.className = "json-preview";
    pre.textContent = JSON.stringify(json, null, 4);

    documentContent.replaceChildren(pre);
}

// IMAGE PREVIEW
function previewImage(fileUrl) {
    const image = document.createElement("img");

    image.src = fileUrl;
    image.alt = documentTitle.textContent;
    image.className = "image-preview";

    documentContent.replaceChildren(image);
}

// ZIP PREVIEW
async function previewZIP(arrayBuffer) {
    if (typeof JSZip === "undefined") {
        throw new Error("JSZip library is not loaded.");
    }

    const zip = await JSZip.loadAsync(arrayBuffer);

    const list = document.createElement("ul");
    list.className = "zip-file-list";

    Object.keys(zip.files).forEach(fileName => {
        const item = document.createElement("li");

        item.textContent = zip.files[fileName].dir
            ? `📁 ${fileName}`
            : `📄 ${fileName}`;

        list.appendChild(item);
    });

    if (!Object.keys(zip.files).length) {
        list.textContent = "This ZIP archive is empty.";
    }

    documentContent.replaceChildren(list);
}

// CSV PARSER
function parseCSV(text) {
    const rows = [];
    let row = [];
    let value = "";
    let insideQuotes = false;

    for (let i = 0; i < text.length; i++) {
        const char = text[i];
        const next = text[i + 1];

        if (char === '"' && insideQuotes && next === '"') {
            value += '"';
            i++;
        } else if (char === '"') {
            insideQuotes = !insideQuotes;
        } else if (char === "," && !insideQuotes) {
            row.push(value);
            value = "";
        } else if ((char === "\n" || char === "\r") && !insideQuotes) {
            if (char === "\r" && next === "\n") i++;

            row.push(value);
            rows.push(row);

            row = [];
            value = "";
        } else {
            value += char;
        }
    }

    if (value.length || row.length) {
        row.push(value);
        rows.push(row);
    }

    return rows.filter(r => r.some(cell => cell.trim() !== ""));
}

// TABLE RENDERER
function renderTable(rows) {
    const table = document.createElement("table");
    table.className = "data-preview-table";

    rows.forEach((row, rowIndex) => {
        const tr = document.createElement("tr");

        row.forEach(cell => {
            const td = document.createElement(
                rowIndex === 0 ? "th" : "td"
            );

            td.textContent = cell;
            tr.appendChild(td);
        });

        table.appendChild(tr);
    });

    documentContent.replaceChildren(table);
}

// SAFELY CREATE HTML FRAGMENT
function createHTMLFragment(html) {
    const template = document.createElement("template");
    template.innerHTML = html;
    return template.content;
}

// ESCAPE HTML
function escapeHTML(value) {
    return String(value).replace(/[&<>"']/g, char => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#039;"
    })[char]);
}

loadDocument();
