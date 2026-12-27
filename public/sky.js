// Resume the sky animations where the visitor last left them: the satellite's
// position, and the brightness of the background stars.
//
// Loaded in <head> without defer, so the saved times are applied before the first
// paint. The animations themselves are CSS: each property below holds the seconds
// already played, which style.css subtracts from the animation delay.
(() => {
  "use strict";
  const CLOCKS = [
    { key: "orbit-seconds", property: "--orbit-seconds", selector: ".orbit__satellite" },
    { key: "twinkle-seconds", property: "--twinkle-seconds", selector: ".stars__layer" },
  ];

  // Storage throws when the visitor blocks site data. The sky then just starts
  // from the beginning, so there is nothing to report.
  const read = (key) => {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  };
  const write = (key, value) => {
    try {
      localStorage.setItem(key, value);
    } catch {
      // See read().
    }
  };

  const parseSeconds = (text) => {
    const seconds = Number.parseFloat(text);
    return Number.isFinite(seconds) && seconds >= 0 ? seconds : 0;
  };

  const clocks = CLOCKS.map((clock) => ({ ...clock, start: parseSeconds(read(clock.key)) }));

  for (const { property, start } of clocks) {
    document.documentElement.style.setProperty(property, String(start));
  }

  addEventListener("pagehide", () => {
    for (const { key, selector, start } of clocks) {
      // Missing when the page has no satellite, or the visitor prefers reduced
      // motion. The saved time then stays as it was.
      const played = document.querySelector(selector)?.getAnimations()[0]?.currentTime;
      if (typeof played === "number") {
        write(key, (start + played / 1000).toFixed(3));
      }
    }
  });
})();
