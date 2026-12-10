// The host's RUNNING bundle, as Pi launches it: `dist/bundle/index.mjs`, a copy of the package
// that carries its OWN classes and its own theme. A real Pi 1.9.0 CLI is `dist/bundle/cli.js`, and
// its `UserMessageComponent` is NOT the class the package's declared entry (`dist/index.mjs`)
// exports — that split is exactly what made the package-entry route patch a class nobody
// instantiates. The two files are distinct modules here for the same reason.
//
// `highlightCode` paints with the bundle's own syntax tone, and `setSyntax` changes it, so a test
// can prove the file card paints through THIS copy (the live one) and follows its theme.
const ESC = '\u001b';

let syntaxSlot = 35;

/** Change the bundle's syntax tone, the way a live theme switch replaces the palette. */
export function setSyntax(slot) {
  syntaxSlot = slot;
}

export function highlightCode(code, language) {
  const slot = language === undefined ? 37 : syntaxSlot;
  return String(code)
    .split('\n')
    .map((line) => (line === '' ? '' : `${ESC}[${slot}m${line}${ESC}[39m`));
}

export function getLanguageFromPath(filePath) {
  return String(filePath).endsWith('.ts') ? 'typescript' : undefined;
}

/** Pi's Markdown child shape, which the prompt card rebuilds from the child's own constructor. */
class Markdown {
  constructor(text, paddingX, paddingY, theme, defaultTextStyle, options) {
    this.text = text;
    this.paddingX = paddingX;
    this.paddingY = paddingY;
    this.theme = theme;
    this.defaultTextStyle = defaultTextStyle;
    this.options = options;
  }

  render(width) {
    return String(this.text)
      .split('\n')
      .map((line) => line.slice(0, Math.max(1, width)));
  }
}

/**
 * The bundle's user message: the class the live conversation instantiates. It carries its own
 * `markdownTheme` — `highlightCode` is the bundle's highlighter, not the package entry's — which
 * is where the extension takes the LIVE highlighter from.
 */
export class UserMessageComponent {
  constructor(text, options = {}) {
    this.text = text;
    this.outputPad = 1;
    this.timestamp = options.timestamp;
    this.markdownTheme = { highlightCode };
    this.children = [new Markdown(text, 1, 1, this.markdownTheme, {}, {})];
  }

  render(width) {
    return [`bundle native prompt ${width}`];
  }
}
