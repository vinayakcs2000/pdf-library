
(function () {
    const THEME_KEY = "pdf-library-theme";

    function applyTheme(theme) {
        document.documentElement.setAttribute("data-theme", theme);

        document.querySelectorAll("#themeToggle, [data-theme-toggle]")
            .forEach(button => {
                button.textContent = theme === "dark" ? "☀" : "☾";

                button.setAttribute(
                    "aria-label",
                    theme === "dark"
                        ? "Switch to light mode"
                        : "Switch to dark mode"
                );
            });
    }

    // Apply saved theme
    const savedTheme = localStorage.getItem(THEME_KEY) || "light";
    applyTheme(savedTheme);

    // Handle theme toggle clicks
    document.addEventListener("click", function (event) {
        const button = event.target.closest(
            "#themeToggle, [data-theme-toggle]"
        );

        if (!button) return;

        const currentTheme =
            document.documentElement.getAttribute("data-theme") || "light";

        const newTheme = currentTheme === "dark" ? "light" : "dark";

        localStorage.setItem(THEME_KEY, newTheme);
        applyTheme(newTheme);
    });
})();
