
/* =========================================
   UPLOADED PDF DATABASE
========================================= */

(function () {
    const DB_NAME = "pdf-library-uploads";
    const DB_VERSION = 1;
    const STORE_NAME = "files";

    function openDatabase() {
        return new Promise((resolve, reject) => {
            const request = indexedDB.open(DB_NAME, DB_VERSION);

            request.onupgradeneeded = event => {
                const db = event.target.result;

                if (!db.objectStoreNames.contains(STORE_NAME)) {
                    db.createObjectStore(STORE_NAME, {
                        keyPath: "id"
                    });
                }
            };

            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
        });
    }

    async function saveUploadedPdf(file) {
        if (!(file instanceof Blob)) {
            throw new Error("Please select a valid PDF file.");
        }

        if (!file.name || !file.name.toLowerCase().endsWith(".pdf")) {
            throw new Error("Only PDF files are supported.");
        }

        // Check the PDF file signature.
        const header = await file.slice(0, 5).text();

        if (header !== "%PDF-") {
            throw new Error("The selected file is not a valid PDF.");
        }

        const id = "uploaded-" + (
            crypto.randomUUID
                ? crypto.randomUUID()
                : Date.now() + "-" + Math.random().toString(36).slice(2)
        );

        const record = {
            id,
            name: file.name,
            size: file.size,
            type: "pdf",
            uploadedAt: new Date().toISOString(),
            blob: file
        };

        const db = await openDatabase();

        return new Promise((resolve, reject) => {
            const transaction = db.transaction(STORE_NAME, "readwrite");

            transaction.objectStore(STORE_NAME).add(record);

            transaction.oncomplete = () => {
                db.close();
                resolve({
                    id,
                    name: record.name,
                    size: record.size,
                    uploadedAt: record.uploadedAt
                });
            };

            transaction.onerror = () => {
                db.close();
                reject(transaction.error);
            };

            transaction.onabort = () => {
                db.close();
                reject(transaction.error || new Error("Upload storage failed."));
            };
        });
    }

    async function getUploadedPdf(id) {
        const db = await openDatabase();

        return new Promise((resolve, reject) => {
            const transaction = db.transaction(STORE_NAME, "readonly");
            const request = transaction.objectStore(STORE_NAME).get(id);

            request.onsuccess = () => {
                db.close();
                resolve(request.result || null);
            };

            request.onerror = () => {
                db.close();
                reject(request.error);
            };
        });
    }

    async function listUploadedPdfs() {
        const db = await openDatabase();

        return new Promise((resolve, reject) => {
            const transaction = db.transaction(STORE_NAME, "readonly");
            const request = transaction.objectStore(STORE_NAME).getAll();

            request.onsuccess = () => {
                db.close();

                const files = (request.result || []).map(record => ({
                    id: record.id,
                    name: record.name,
                    size: record.size,
                    uploadedAt: record.uploadedAt
                }));

                files.sort((a, b) =>
                    new Date(b.uploadedAt) - new Date(a.uploadedAt)
                );

                resolve(files);
            };

            request.onerror = () => {
                db.close();
                reject(request.error);
            };
        });
    }

    async function deleteUploadedPdf(id) {
        const db = await openDatabase();

        return new Promise((resolve, reject) => {
            const transaction = db.transaction(STORE_NAME, "readwrite");

            transaction.objectStore(STORE_NAME).delete(id);

            transaction.oncomplete = () => {
                db.close();
                resolve(true);
            };

            transaction.onerror = () => {
                db.close();
                reject(transaction.error);
            };
        });
    }

    // Make the functions available to both viewers.
    window.UploadedPdfDB = {
        saveUploadedPdf,
        getUploadedPdf,
        listUploadedPdfs,
        deleteUploadedPdf
    };
})();
