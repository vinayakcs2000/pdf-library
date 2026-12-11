
/* =========================================
   PDF UPLOAD PAGE
========================================= */

(function () {
    const fileInput = document.getElementById("fileInput");
    const browseButton = document.getElementById("browseButton");
    const dropZone = document.getElementById("dropZone");
    const uploadList = document.getElementById("uploadList");
    const emptyState = document.getElementById("emptyState");
    const uploadStatus = document.getElementById("uploadStatus");
    const fileCount = document.getElementById("fileCount");

    function formatBytes(bytes) {
        if (bytes === 0) return "0 Bytes";

        const units = ["Bytes", "KB", "MB", "GB"];
        const index = Math.floor(Math.log(bytes) / Math.log(1024));

        return (
            (bytes / Math.pow(1024, index)).toFixed(2) +
            " " +
            units[index]
        );
    }

    function formatDate(date) {
        return new Date(date).toLocaleString();
    }

    function showStatus(message, type = "info") {
        uploadStatus.textContent = message;
        uploadStatus.className = `status-message visible ${type}`;
    }

    function clearStatus() {
        uploadStatus.textContent = "";
        uploadStatus.className = "status-message";
    }

    async function loadUploadedFiles() {
        try {
            const files = await window.UploadedPdfDB.listUploadedPdfs();

            uploadList.replaceChildren();

            emptyState.style.display =
                files.length === 0 ? "block" : "none";

            fileCount.textContent =
                `${files.length} uploaded document${files.length === 1 ? "" : "s"}`;

            files.forEach(file => {
                const card = document.createElement("article");
                card.className = "upload-card";

                const details = document.createElement("div");
                details.className = "file-details";

                const icon = document.createElement("div");
                icon.className = "pdf-icon";
                icon.textContent = "PDF";

                const info = document.createElement("div");

                const name = document.createElement("h3");
                name.className = "file-name";
                name.textContent = file.name;

                const meta = document.createElement("p");
                meta.className = "file-meta";
                meta.textContent =
                    `${formatBytes(file.size)} · Uploaded ${formatDate(file.uploadedAt)}`;

                info.append(name, meta);
                details.append(icon, info);

                const actions = document.createElement("div");
                actions.className = "file-actions";

                const readerLink = document.createElement("a");
                readerLink.className = "action-button reader";
                readerLink.href =
                    `reader.html?id=${encodeURIComponent(file.id)}`;
                readerLink.textContent = "Standard Reader";

                const figmaLink = document.createElement("a");
                figmaLink.className = "action-button";
                figmaLink.href =
                    `figmaview.html?id=${encodeURIComponent(file.id)}`;
                figmaLink.textContent = "Figma View";

                const deleteButton = document.createElement("button");
                deleteButton.type = "button";
                deleteButton.className = "action-button delete";
                deleteButton.textContent = "Delete";

                deleteButton.addEventListener("click", async () => {
                    const confirmed = window.confirm(
                        `Delete "${file.name}" from browser storage?`
                    );

                    if (!confirmed) return;

                    try {
                        await window.UploadedPdfDB.deleteUploadedPdf(file.id);

                        showStatus("PDF deleted successfully.", "success");

                        await loadUploadedFiles();

                    } catch (error) {
                        console.error("Delete failed:", error);
                        showStatus(
                            error.message || "Unable to delete this PDF.",
                            "error"
                        );
                    }
                });

                actions.append(readerLink, figmaLink, deleteButton);
                card.append(details, actions);

                uploadList.appendChild(card);
            });

        } catch (error) {
            console.error("Unable to load uploaded PDFs:", error);

            showStatus(
                "Unable to read uploaded PDFs from browser storage.",
                "error"
            );
        }
    }

    async function uploadFiles(files) {
        if (!files || files.length === 0) return;

        clearStatus();

        let successful = 0;
        let failed = [];

        for (const file of files) {
            showStatus(`Saving ${file.name}...`, "info");

            try {
                await window.UploadedPdfDB.saveUploadedPdf(file);
                successful++;

            } catch (error) {
                console.error("Upload failed:", file.name, error);

                failed.push(`${file.name}: ${error.message}`);
            }
        }

        await loadUploadedFiles();

        if (successful > 0 && failed.length === 0) {
            showStatus(
                `${successful} PDF file${successful === 1 ? "" : "s"} saved successfully.`,
                "success"
            );

        } else if (successful > 0) {
            showStatus(
                `${successful} PDF file(s) saved. ${failed.length} failed: ${failed.join(" | ")}`,
                "error"
            );

        } else {
            showStatus(
                failed.join(" | ") || "No files were uploaded.",
                "error"
            );
        }

        fileInput.value = "";
    }

    // Browse files.
    browseButton.addEventListener("click", () => {
        fileInput.click();
    });

    fileInput.addEventListener("change", event => {
        uploadFiles(event.target.files);
    });

    // Drag and drop.
    ["dragenter", "dragover"].forEach(eventName => {
        dropZone.addEventListener(eventName, event => {
            event.preventDefault();
            event.stopPropagation();

            dropZone.classList.add("drag-over");
        });
    });

    ["dragleave", "drop"].forEach(eventName => {
        dropZone.addEventListener(eventName, event => {
            event.preventDefault();
            event.stopPropagation();

            dropZone.classList.remove("drag-over");
        });
    });

    dropZone.addEventListener("drop", event => {
        uploadFiles(event.dataTransfer.files);
    });

    // Load previously uploaded PDFs.
    loadUploadedFiles();

})();
