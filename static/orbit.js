// Resume the homepage satellite where the visitor last left it.
//
// Loaded in <head> without defer, so the saved position is applied before the
// first paint. The orbit itself is CSS: --orbit-progress (0 to 1) sets a negative
// animation delay in style.css.
(() => {
  "use strict";
  const KEY = "orbit-progress";

  // Storage throws when the visitor blocks site data. The orbit then just starts
  // from the beginning, so there is nothing to report.
  const read = () => {
    try {
      return localStorage.getItem(KEY);
    } catch {
      return null;
    }
  };
  const write = (value) => {
    try {
      localStorage.setItem(KEY, value);
    } catch {
      // See read().
    }
  };

  const saved = Number.parseFloat(read());
  if (saved >= 0 && saved < 1) {
    document.documentElement.style.setProperty("--orbit-progress", String(saved));
  }

  addEventListener("pagehide", () => {
    const satellite = document.querySelector(".orbit__satellite");
    // No animation when the visitor prefers reduced motion.
    const animation = satellite?.getAnimations()[0];
    const progress = animation?.effect.getComputedTiming().progress;
    if (typeof progress === "number") {
      write(progress.toFixed(4));
    }
  });
})();
