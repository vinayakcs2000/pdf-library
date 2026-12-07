
window.DOCUMENTS_URL = "./data/documents.json";

window.DocumentAccess = {

    // Check whether the user can access a document
    async requestAccess(documentData) {

        if (!documentData.passwordProtected) {
            return true;
        }

        const enteredPassword = window.prompt(
            `Enter password to access: ${documentData.title}`
        );

        if (enteredPassword === null) {
            return false;
        }

        if (enteredPassword !== documentData.password) {
            alert("Incorrect password. Access denied.");
            return false;
        }

        return true;
    },

    // Download a document after checking its password
    async download(documentData) {

        const allowed = await this.requestAccess(documentData);

        if (!allowed) {
            return;
        }

        const fileUrl = new URL(
            documentData.file,
            document.baseURI
        ).href;

        const link = document.createElement("a");

        link.href = fileUrl;
        link.download = documentData.file.split("/").pop();

        document.body.appendChild(link);
        link.click();
        link.remove();
    },

    // Find a document from documents.json
    async getDocument(documentId) {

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

        return documentData;
    }
};


// Handle protected download buttons across pages
document.addEventListener("click", async function(event) {

    const button = event.target.closest("[data-document-download]");

    if (!button) {
        return;
    }

    event.preventDefault();

    if (button.dataset.downloading === "true") {
        return;
    }

    button.dataset.downloading = "true";

    try {
        const documentData = await window.DocumentAccess.getDocument(
            button.dataset.documentId
        );

        await window.DocumentAccess.download(documentData);

    } catch (error) {
        console.error(error);
        alert(error.message);

    } finally {
        button.dataset.downloading = "false";
    }
});
