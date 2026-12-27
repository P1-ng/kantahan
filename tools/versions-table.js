// Writes the "Versions" table in README.md from CHANGELOG.md, so patch notes are only written once.
//   node tools/versions-table.js          update README.md (run it after naming the new version in CHANGELOG.md)
//   node tools/versions-table.js --check  only check that README.md is up to date (publish-update.ps1 does this)
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8').replace(/\r\n/g, '\n');
const REPO = 'https://github.com/P1-ng/kantahan';
const OLD = 'https://github.com/P1-ng/kantahan-updates'; // phone app downloads of 1.23 to 1.26
const oldRepo = fs.existsSync(path.join(root, 'android', 'update-mirror.txt')); // links go away together with that repo

const versions = read('CHANGELOG.md').split(/^## /m).slice(1)
  .map(s => ({ m: /^(\d+\.\d+)\s+\S+\s+(\d{4}-\d\d-\d\d)\n([\s\S]*)$/.exec(s) })).filter(x => x.m)
  .map(({ m }) => ({ v: m[1], date: m[2], notes: m[3].trim() }));

function downloads(v) {
  const n = Number(v.split('.')[1]), at = `${REPO}/releases/download/v${v}/`;
  if (n >= 27) return [`[Windows](${at}Kantahan-Setup.exe)`, `[Portable](${at}Kantahan-Portable.zip)`, `[Android](${at}Kantahan.apk)`, `[Linux](${at}kantahan-linux.tar.gz)`];
  return n >= 23 && oldRepo ? [`[Android](${OLD}/releases/download/v${v}/Kantahan.apk)`] : [];
}
const rows = versions.map((x, i) => {
  const prev = versions[i + 1], dl = downloads(x.v), count = (x.notes.match(/^- /gm) || []).length;
  const page = Number(x.v.split('.')[1]) >= 27 ? `[**${x.v}**](${REPO}/releases/tag/v${x.v})` : `**${x.v}**`;
  const title = `${count} ${count === 1 ? 'change' : 'changes'}${prev ? ' since ' + prev.v : ''}`;
  return `<tr>\n<td valign="top">\n\n${page}${i ? '' : ' · latest'}<br>${x.date}${dl.length ? '<br><br>' + dl.join('<br>') : ''}\n\n</td>\n<td valign="top">\n\n` +
    `<details${i ? '' : ' open'}>\n<summary><b>${title}</b></summary>\n\n${x.notes}\n\n</details>\n\n</td>\n</tr>`;
});
const table = `<table>\n<tr><th align="left" width="150">Version</th><th align="left">What changed</th></tr>\n${rows.join('\n')}\n</table>`;

const raw = fs.readFileSync(path.join(root, 'README.md'), 'utf8'), readme = raw.replace(/\r\n/g, '\n');
const re = /(<!-- versions:start[^\n]*-->\n)[\s\S]*?(\n<!-- versions:end -->)/;
if (!re.test(readme)) throw new Error('README.md has no versions:start / versions:end markers');
const next = readme.replace(re, (m, a, b) => a + '\n' + table + '\n' + b);
if (process.argv.includes('--check')) {
  if (next !== readme) { console.error('The Versions table in README.md is out of date. Run: node tools/versions-table.js'); process.exit(1); }
  console.log('Versions table is up to date');
} else {
  fs.writeFileSync(path.join(root, 'README.md'), raw.includes('\r\n') ? next.replace(/\n/g, '\r\n') : next);
  console.log(`Versions table: ${versions.map(x => x.v).join(', ')}`);
}
