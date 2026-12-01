/**
 * lib/utils/thermalPrint.ts
 *
 * Dedicated 80mm / 58mm Thermal Receipt Print Engine for Skyfox POS.
 *
 * Why this exists:
 * 1. Physical 80mm thermal printers (Epson TM-T20/T82, Xprinter XP-80, Bixolon, Star, Rongta)
 *    use 79.5mm paper with an actual hardware heating element (printable width) of ~72mm
 *    (576 dots @ 203 DPI; some OS drivers expose 68mm–72mm). Setting CSS width to 80mm overflows
 *    the printhead and clips right-aligned totals and invoice numbers.
 *    -> We lock `@page { size: 80mm auto; margin: 0mm; }` and constrain the printable receipt box
 *       to `70mm` (`box-sizing: border-box; padding: 2mm 2.5mm`) for 80mm rolls (`48mm` for 58mm),
 *       guaranteeing 100% fit with zero horizontal clipping.
 * 2. Thermal printers are 1-bit monochrome (black or white). Grey CSS colors (`text-zinc-500`,
 *    `text-zinc-600`, thin 1px monospace serifs) get halftone-dithered by printer drivers into
 *    faint, broken dots.
 *    -> Every text node and divider in print mode is forced to pure `#000000` solid black,
 *       using a crisp sans-serif font stack with `tabular-nums` and >=600 font-weight so every
 *       character fires multiple solid thermal dots.
 * 3. Printing inside a clean offscreen `<iframe>` eliminates browser URL/date headers & footers
 *    (via `@page { margin: 0 }`), prevents dark-mode modal/backdrop clipping, and sizes page height
 *    strictly to the receipt content so auto-cutters cut cleanly right below the footer.
 */

export type ThermalPaperWidth = "80mm" | "58mm";
export type ThermalFontScale = "compact" | "normal" | "large";

export interface ThermalPrintOptions {
  paperWidth?: ThermalPaperWidth;
  fontSize?: ThermalFontScale;
  title?: string;
}

/**
 * Generates `@media print` CSS for inline fallback when a user presses Ctrl+P / Cmd+P directly.
 */
export function buildInlineThermalPrintCss(
  elementSelector: string,
  paperWidth: ThermalPaperWidth = "80mm",
  fontSize: ThermalFontScale = "normal"
): string {
  const pageSizeWidth = paperWidth === "58mm" ? "58mm" : "80mm";
  // Safe hardware printhead width: 70mm on 80mm rolls (72mm head), 48mm on 58mm rolls (48mm head)
  const printableWidth = paperWidth === "58mm" ? "48mm" : "70mm";
  const pad = paperWidth === "58mm" ? "1.5mm 1.5mm 4mm 1.5mm" : "2mm 2.5mm 4mm 2.5mm";
  const basePx =
    paperWidth === "58mm"
      ? fontSize === "compact"
        ? "10.5px"
        : fontSize === "large"
        ? "12px"
        : "11px"
      : fontSize === "compact"
      ? "11px"
      : fontSize === "large"
      ? "13px"
      : "12px";

  return `
    @page {
      size: ${pageSizeWidth} auto;
      margin: 0mm !important;
    }
    @media print {
      html, body {
        width: ${printableWidth} !important;
        max-width: ${printableWidth} !important;
        margin: 0 !important;
        padding: 0 !important;
        background: #ffffff !important;
        color: #000000 !important;
        overflow: visible !important;
        height: auto !important;
        -webkit-print-color-adjust: exact !important;
        print-color-adjust: exact !important;
      }
      body * {
        visibility: hidden !important;
      }
      ${elementSelector},
      ${elementSelector} * {
        visibility: visible !important;
      }
      ${elementSelector} {
        position: absolute !important;
        left: 0 !important;
        top: 0 !important;
        width: ${printableWidth} !important;
        max-width: ${printableWidth} !important;
        min-width: 0 !important;
        box-sizing: border-box !important;
        margin: 0 !important;
        padding: ${pad} !important;
        background: #ffffff !important;
        color: #000000 !important;
        font-family: "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif !important;
        font-size: ${basePx} !important;
        font-weight: 600 !important;
        line-height: 1.35 !important;
        font-variant-numeric: tabular-nums !important;
        -webkit-font-smoothing: none !important;
        text-rendering: geometricPrecision !important;
        box-shadow: none !important;
        border: none !important;
        border-radius: 0 !important;
        overflow: visible !important;
        max-height: none !important;
        transform: none !important;
      }
      ${elementSelector} * {
        color: #000000 !important;
        opacity: 1 !important;
        text-shadow: none !important;
        box-sizing: border-box !important;
        font-family: "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif !important;
        font-variant-numeric: tabular-nums !important;
        border-color: #000000 !important;
      }
      ${elementSelector} .thermal-invert-badge {
        background: #000000 !important;
        color: #ffffff !important;
      }
      ${elementSelector} .thermal-invert-badge * {
        color: #ffffff !important;
      }
      ${elementSelector} .thermal-bar {
        background-color: #000000 !important;
      }
      ${elementSelector} .no-print {
        display: none !important;
      }
    }
  `;
}

/**
 * Full standalone stylesheet injected into the dedicated offscreen thermal print `<iframe>`.
 */
function buildStandaloneIframeCss(
  paperWidth: ThermalPaperWidth,
  fontSize: ThermalFontScale
): string {
  const pageSizeWidth = paperWidth === "58mm" ? "58mm" : "80mm";
  const printableWidth = paperWidth === "58mm" ? "48mm" : "70mm";
  const pad = paperWidth === "58mm" ? "1.5mm 1.5mm 4mm 1.5mm" : "2mm 2.5mm 4mm 2.5mm";
  const basePx =
    paperWidth === "58mm"
      ? fontSize === "compact"
        ? "10.5px"
        : fontSize === "large"
        ? "12px"
        : "11px"
      : fontSize === "compact"
      ? "11px"
      : fontSize === "large"
      ? "13px"
      : "12px";

  return `
    @page {
      size: ${pageSizeWidth} auto;
      margin: 0mm !important;
    }
    *, *::before, *::after {
      box-sizing: border-box !important;
      -webkit-print-color-adjust: exact !important;
      print-color-adjust: exact !important;
    }
    html, body {
      margin: 0 !important;
      padding: 0 !important;
      width: ${printableWidth} !important;
      max-width: ${printableWidth} !important;
      height: auto !important;
      background: #ffffff !important;
      color: #000000 !important;
      font-family: "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif !important;
      font-size: ${basePx} !important;
      font-weight: 600 !important;
      line-height: 1.35 !important;
      font-variant-numeric: tabular-nums !important;
      -webkit-font-smoothing: none !important;
      text-rendering: geometricPrecision !important;
      overflow: visible !important;
      visibility: visible !important;
    }
    @media print {
      html, body, #thermal-print-root, #thermal-print-root * {
        visibility: visible !important;
        overflow: visible !important;
      }
      html, body {
        width: ${printableWidth} !important;
        max-width: ${printableWidth} !important;
        height: auto !important;
        margin: 0 !important;
        padding: 0 !important;
        background: #ffffff !important;
      }
    }
    #thermal-print-root {
      display: block !important;
      position: static !important;
      width: ${printableWidth} !important;
      max-width: ${printableWidth} !important;
      min-width: 0 !important;
      height: auto !important;
      margin: 0 !important;
      padding: ${pad} !important;
      background: #ffffff !important;
      color: #000000 !important;
      border: none !important;
      border-radius: 0 !important;
      box-shadow: none !important;
      visibility: visible !important;
      opacity: 1 !important;
    }
    /* Force 100% pure black on every text & border element to prevent thermal grey dithering */
    #thermal-print-root,
    #thermal-print-root *:not(.thermal-invert-badge):not(.thermal-invert-badge *) {
      color: #000000 !important;
      opacity: 1 !important;
      text-shadow: none !important;
      font-family: "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif !important;
      font-variant-numeric: tabular-nums !important;
    }
    #thermal-print-root [class*="border-"] {
      border-color: #000000 !important;
    }
    #thermal-print-root p,
    #thermal-print-root span,
    #thermal-print-root div {
      font-weight: 600;
      word-break: break-word;
      overflow-wrap: anywhere;
    }
    #thermal-print-root h1,
    #thermal-print-root h2,
    #thermal-print-root h3,
    #thermal-print-root .font-black {
      font-weight: 900 !important;
      letter-spacing: -0.01em !important;
    }
    #thermal-print-root .font-extrabold {
      font-weight: 800 !important;
    }
    #thermal-print-root .font-bold {
      font-weight: 700 !important;
    }
    /* Keep right-hand money/value columns unclipped and non-wrapping */
    #thermal-print-root .thermal-row {
      display: flex !important;
      justify-content: space-between !important;
      align-items: baseline !important;
      gap: 6px !important;
      width: 100% !important;
    }
    #thermal-print-root .thermal-row > :first-child {
      min-width: 0 !important;
      flex: 1 1 auto !important;
      overflow-wrap: anywhere !important;
    }
    #thermal-print-root .thermal-row > :last-child {
      flex: 0 0 auto !important;
      white-space: nowrap !important;
      text-align: right !important;
      font-weight: 700 !important;
    }
    #thermal-print-root .thermal-bar,
    #thermal-print-root .bg-zinc-900,
    #thermal-print-root .bg-black {
      background-color: #000000 !important;
    }
    #thermal-print-root .thermal-invert-badge {
      background-color: #000000 !important;
      color: #ffffff !important;
    }
    #thermal-print-root .thermal-invert-badge * {
      color: #ffffff !important;
    }
    #thermal-print-root img {
      max-width: 48mm !important;
      max-height: 16mm !important;
      object-fit: contain !important;
      filter: contrast(1.25);
    }
    #thermal-print-root .no-print,
    #thermal-print-root button {
      display: none !important;
    }
  `;
}

/**
 * Clones a receipt DOM node into a clean zero-chrome `<iframe>` sized specifically for 80mm / 58mm
 * thermal printers, waits for images/stylesheets to load, and triggers native print.
 */
export function printThermalElement(
  elementId: string,
  options: ThermalPrintOptions = {}
): void {
  if (typeof window === "undefined" || typeof document === "undefined") return;

  const paperWidth: ThermalPaperWidth = options.paperWidth || "80mm";
  const fontSize: ThermalFontScale = options.fontSize || "normal";
  const sourceEl = document.getElementById(elementId);

  if (!sourceEl) {
    window.print();
    return;
  }

  try {
    const clone = sourceEl.cloneNode(true) as HTMLElement;
    clone.id = "thermal-print-root";

    // Materialize any live <input> / <textarea> values (e.g. Receipt Settings live editor)
    const origInputs = sourceEl.querySelectorAll("input, textarea");
    const cloneInputs = clone.querySelectorAll("input, textarea");
    origInputs.forEach((orig, idx) => {
      const target = cloneInputs[idx];
      if (!target) return;
      const val = (orig as HTMLInputElement | HTMLTextAreaElement).value || "";
      const span = document.createElement("div");
      span.className = target.className;
      span.textContent = val;
      target.replaceWith(span);
    });

    // Copy Tailwind / app stylesheets into the iframe, EXCLUDING any page-level
    // `visibility: hidden` print stylesheets that would otherwise hide `#thermal-print-root`
    const headStyles = Array.from(
      document.querySelectorAll('link[rel="stylesheet"], style')
    )
      .filter((node) => {
        if (node.tagName === "STYLE") {
          const css = node.textContent || "";
          if (/visibility\s*:\s*hidden/i.test(css)) {
            return false;
          }
        }
        return true;
      })
      .map((node) => node.outerHTML)
      .join("\n");

    // Clean up any previous thermal print iframe before creating a fresh one
    const existingIframe = document.getElementById("skyfox-thermal-print-iframe");
    if (existingIframe && existingIframe.parentNode) {
      existingIframe.parentNode.removeChild(existingIframe);
    }

    const iframe = document.createElement("iframe");
    iframe.id = "skyfox-thermal-print-iframe";
    iframe.setAttribute("aria-hidden", "true");
    // Keep non-zero layout dimensions offscreen so Chromium renders full height before printing
    iframe.style.position = "fixed";
    iframe.style.left = "-9999px";
    iframe.style.top = "0";
    iframe.style.width = paperWidth === "58mm" ? "48mm" : "70mm";
    iframe.style.height = "1200px";
    iframe.style.border = "0";
    iframe.style.pointerEvents = "none";
    document.body.appendChild(iframe);

    const doc = iframe.contentWindow?.document;
    const printWin = iframe.contentWindow;
    if (!doc || !printWin) {
      document.body.removeChild(iframe);
      window.print();
      return;
    }

    const docTitle = (options.title || "").replace(/[<>&"]/g, "");
    doc.open();
    doc.write(`<!DOCTYPE html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>${docTitle}</title>
    ${headStyles}
    <style>${buildStandaloneIframeCss(paperWidth, fontSize)}</style>
  </head>
  <body>
    ${clone.outerHTML}
  </body>
</html>`);
    doc.close();

    const cleanupIframe = () => {
      if (iframe.parentNode) {
        iframe.parentNode.removeChild(iframe);
      }
    };

    // Keep iframe alive for the ENTIRE duration of Chrome Print Preview;
    // only remove once the browser fires `afterprint` (or next print call replaces it).
    printWin.addEventListener("afterprint", cleanupIframe, { once: true });

    let printed = false;
    const executePrint = () => {
      if (printed) return;
      printed = true;
      try {
        printWin.focus();
        printWin.print();
      } catch {
        cleanupIframe();
        window.print();
      }
    };

    // Wait for copied stylesheets (<link>) and store logo <img> to load before opening print preview
    const waitForAssets = () => {
      const pendingLinks = Array.from(
        doc.querySelectorAll('link[rel="stylesheet"]')
      ).filter((link) => !(link as HTMLLinkElement).sheet);
      const pendingImgs = Array.from(doc.images || []).filter(
        (img) => !img.complete
      );
      const pending: Element[] = [...pendingLinks, ...pendingImgs];

      if (pending.length === 0) {
        setTimeout(executePrint, 120);
        return;
      }

      let remaining = pending.length;
      const doneOne = () => {
        remaining -= 1;
        if (remaining <= 0) setTimeout(executePrint, 100);
      };
      pending.forEach((el) => {
        el.addEventListener("load", doneOne, { once: true });
        el.addEventListener("error", doneOne, { once: true });
      });
      setTimeout(executePrint, 800);
    };

    if (doc.readyState === "complete") {
      waitForAssets();
    } else {
      iframe.onload = waitForAssets;
      setTimeout(waitForAssets, 350);
    }
  } catch {
    window.print();
  }
}
