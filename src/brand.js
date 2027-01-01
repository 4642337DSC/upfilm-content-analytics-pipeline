import fs from 'node:fs/promises';

// Fonts and logos shared by the dashboard and the clients index. All of it is
// embedded in the page rather than linked: a private client's page has to be
// one self-contained file (see src/private.js), and a page that carries its
// own assets can't half-load.
var LOGO_DIR = new URL('../assets/logos/', import.meta.url);
var FONT_DIR = new URL('../templates/fonts/', import.meta.url);
var LOGO_TYPES = { svg: 'image/svg+xml', png: 'image/png' };

// The two subsets Romanian needs: basic Latin, then ă ș ț and the rest.
var RUBIK_SUBSETS = [
  ['rubik-latin.woff2', 'U+20-7E,U+A0-FF,U+131,U+152-153,U+2BC,U+2C6,U+2DA,U+2DC,U+300-301,U+303-304,U+308,U+2013-2014,U+2018-201A,U+201C-201E,U+2022,U+2026,U+2039-203A,U+2044,U+20AC,U+2122,U+2212,U+2215'],
  ['rubik-latin-ext.woff2', 'U+100-130,U+132-151,U+154-161,U+164-17F,U+192,U+1FC-1FF,U+218-21B,U+237,U+2C7,U+2DD,U+302,U+306-307,U+30A-30C,U+326-328,U+1E80-1E85,U+1E9E,U+1EF2-1EF3,U+2020,U+20AA,U+20AE,U+20B4,U+20B8-20B9,U+20BD']
];

export function escapeHtml(value) {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// For data embedded in a <script>: a "</script>" inside a transcript would
// otherwise end the script early.
export function toScriptJson(value) {
  return JSON.stringify(value).replace(/</g, '\\u003c');
}

// CLIENT_NAME is written in capitals for some clients ("MIRADEX"), which
// reads as shouting next to the others. Short names stay, they may be initials.
export function displayName(name) {
  var text = String(name);
  return text.length > 4 && /^\p{Lu}+$/u.test(text) ? text.charAt(0) + text.slice(1).toLowerCase() : text;
}

export async function rubikFontFaces() {
  var faces = [];
  for (var subset of RUBIK_SUBSETS) {
    var font = await fs.readFile(new URL(subset[0], FONT_DIR));
    faces.push('@font-face{font-family:Rubik;font-weight:300 900;font-display:swap;src:url(data:font/woff2;base64,' +
      font.toString('base64') + ') format("woff2");unicode-range:' + subset[1] + '}');
  }
  return faces.join('\n');
}

async function logoDataUri(file) {
  for (var ext of Object.keys(LOGO_TYPES)) {
    try {
      var image = await fs.readFile(new URL(file + '.' + ext, LOGO_DIR));
      return 'data:' + LOGO_TYPES[ext] + ';base64,' + image.toString('base64');
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
    }
  }
  return null;
}

export function upfilmLogo() { return logoDataUri('upfilm'); }

// A client's white logo from assets/logos/, as HTML: <slug>.(svg|png) holds
// the whole logo, <slug>-symbol.(svg|png) only the symbol, so the name is set
// in type beside it. Without a file the name alone stands in.
export async function clientLogoHtml(slug, name) {
  var label = escapeHtml(displayName(name));
  var logo = await logoDataUri(slug);
  if (logo) return '<img class="logo" src="' + logo + '" alt="' + label + '">';
  var symbol = await logoDataUri(slug + '-symbol');
  return (symbol ? '<img class="logo" src="' + symbol + '" alt="">' : '') + '<span class="logo-name">' + label + '</span>';
}
