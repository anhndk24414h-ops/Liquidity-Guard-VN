/* Decorative flow behind the welcome content. */
(function () {
  "use strict";

  const canvas = document.getElementById("flow-canvas");
  const preference = window.matchMedia?.("(prefers-reduced-motion: reduce)");
  let visible = false;
  let frame = null;
  let previousTime = null;
  let elapsed = 0;
  let width = 0;
  let height = 0;
  let context;
  let palettes;

  function updateSize() {
    const bounds = canvas.getBoundingClientRect();
    const nextWidth = Math.round(bounds.width);
    const nextHeight = Math.round(bounds.height);
    if (nextWidth <= 0 || nextHeight <= 0) return;
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    const pixelWidth = Math.round(nextWidth * ratio);
    const pixelHeight = Math.round(nextHeight * ratio);
    if (context && canvas.width === pixelWidth && canvas.height === pixelHeight) return;

    context = canvas.getContext("2d");
    if (!context) return;
    width = nextWidth;
    height = nextHeight;
    canvas.width = pixelWidth;
    canvas.height = pixelHeight;
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    palettes = [
      ["#3a7468", "#62c6ac", "#7acdb6", "#37685f"],
      ["#41676b", "#62a7a0", "#78b1b0", "#396e68"],
    ].map(colors => {
      const gradient = context.createLinearGradient(0, 0, width, height);
      colors.forEach((color, index) => gradient.addColorStop(index / (colors.length - 1), color));
      return gradient;
    });
  }

  function flowY(x, lane, band) {
    const phase = elapsed * .29;
    const turn = band === 0 ? .68 - .38 * x : .25 + .48 * x;
    const tide = Math.sin(x * 6.4 + phase + band * 1.85) * .105;
    const envelope = .46 + .54 * Math.sin(Math.PI * x);
    const offset = (lane - .5) * (.22 + band * .045) * envelope;
    return (turn + tide + offset) * height;
  }

  function paint() {
    if (!context || !visible) return;
    context.clearRect(0, 0, width, height);
    const lanes = width > 680 ? 14 : 9;
    const segments = width > 680 ? 62 : 38;
    for (let band = 0; band < 2; band += 1) {
      context.strokeStyle = palettes[band];
      for (let i = 0; i < lanes; i += 1) {
        const lane = i / (lanes - 1);
        context.globalAlpha = (band === 0 ? .25 : .17) + Math.sin(lane * Math.PI) * .15;
        context.lineWidth = i % 6 === 0 ? 1.1 : .75;
        context.beginPath();
        context.moveTo(0, flowY(0, lane, band));
        for (let step = 1; step <= segments; step += 1) {
          const x = step / segments;
          context.lineTo(x * width, flowY(x, lane, band));
        }
        context.stroke();
      }
    }
    context.globalAlpha = 1;
  }

  function stop() {
    if (frame !== null) window.cancelAnimationFrame(frame);
    frame = null;
    previousTime = null;
  }

  function schedule() {
    if (frame === null && visible && context && !preference?.matches && !document.hidden) {
      frame = window.requestAnimationFrame(tick);
    }
  }

  function tick(time) {
    frame = null;
    const delta = previousTime === null ? 0 : Math.min(50, time - previousTime);
    previousTime = time;
    elapsed += delta / 1000;
    paint();
    schedule();
  }

  function resize() {
    if (!visible) return;
    updateSize();
    paint();
    schedule();
  }

  preference?.addEventListener?.("change", event => event.matches ? stop() : resize());
  window.addEventListener("resize", resize);
  document.addEventListener("visibilitychange", () => document.hidden ? stop() : resize());

  globalThis.LiquidityWelcome = Object.freeze({
    setVisible(show) {
      visible = show;
      if (show) resize();
      else stop();
    },
  });
})();
