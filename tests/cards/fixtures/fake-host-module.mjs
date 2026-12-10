// The host package's DECLARED ENTRY (`dist/index.mjs`): the module `package.json` names for
// `import "@earendil-works/pi-coding-agent"`. It is NOT the module the running CLI instantiates —
// that is the bundle beside it (`fake-bundle-module.mjs`, `dist/bundle/index.mjs`) — so its
// `UserMessageComponent` is a DIFFERENT class object, exactly as on Pi 1.9.0. The three members
// these cards read are here, and their answers are marked so a row proves which copy painted it.
const ESC = '\u001b';

/**
 * Pi's own highlighter shape: one string per line, the active theme's roles applied. Called with a
 * language it paints syntax colour; called without one it paints the uniform code tone, which is the
 * two-pass pair `lib/extension-support/files-seams.ts` uses to tell real syntax colour from plain.
 */
export function highlightCode(code, language) {
  const slot = language === undefined ? 37 : 36;
  return String(code)
    .split('\n')
    .map((line) => (line === '' ? '' : `${ESC}[${slot}m${line}${ESC}[39m`));
}

/** Pi's own language mapper, narrowed to the one extension these tests read. */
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
 * Pi's user message: a container whose one child is the Markdown the prompt card clones. Its own
 * `render` is the host's row, which the card replaces while `Card message` says `chat`.
 */
export class UserMessageComponent {
  constructor(text, options = {}) {
    this.text = text;
    this.outputPad = 1;
    this.timestamp = options.timestamp;
    this.children = [new Markdown(text, 1, 1, { fg: (_role, value) => value }, {}, {})];
  }

  render(width) {
    return [`native prompt ${width}`];
  }
}
