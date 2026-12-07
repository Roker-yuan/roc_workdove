const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const appConfig = require('../src-tauri/tauri.conf.json');
const productSlug = appConfig.productName.replace(/\s+/g, '-');
const targets = [
  { rust: 'aarch64-apple-darwin', platform: 'darwin-aarch64', label: 'mac-arm64' },
  { rust: 'x86_64-apple-darwin', platform: 'darwin-x86_64', label: 'mac-x64' },
  { rust: 'aarch64-pc-windows-msvc', platform: 'windows-aarch64', label: 'win-arm64' },
  { rust: 'x86_64-pc-windows-msvc', platform: 'windows-x86_64', label: 'win-x64' },
];

function secureUrl(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.hash) {
    throw new Error('The update endpoint must be an HTTPS URL without credentials or a fragment.');
  }
  return url.href;
}

function repositoryUrl() {
  const repository = process.env.GITHUB_REPOSITORY;
  if (!repository || !/^[\w.-]+\/[\w.-]+$/.test(repository)) {
    throw new Error('Set GITHUB_REPOSITORY to the ROC Dove owner/repository or supply WORKDOVE_UPDATE_URL.');
  }
  return secureUrl((process.env.GITHUB_SERVER_URL || 'https://github.com') + '/' + repository);
}

function version() {
  const js = require('../package.json').version;
  const tauri = appConfig.version;
  const rust = fs.readFileSync(path.join(root, 'src-tauri/Cargo.toml'), 'utf8')
    .match(/^version = "([^"]+)"$/m)?.[1];
  if (js !== tauri || js !== rust || !/^\d+\.\d+\.\d+$/.test(js)) {
    throw new Error('Set package.json, tauri.conf.json and Cargo.toml to the same stable version.');
  }
  if (process.env.GITHUB_REF_TYPE === 'tag' && process.env.GITHUB_REF_NAME !== 'v' + js) {
    throw new Error('The release tag must match the application version (v' + js + ').');
  }
  return js;
}

function releaseNotes(currentVersion) {
  const file = 'release-notes/v' + currentVersion + '.md';
  const source = path.join(root, file);
  if (!fs.existsSync(source)) throw new Error('Write the user-facing changes in ' + file + ' before publishing.');
  const notes = fs.readFileSync(source, 'utf8').trim();
  if (!/^[-*+][ \t]+\S/m.test(notes) || [...notes].length > 8_000) {
    throw new Error(file + ' must include a change list and fit within 8,000 characters.');
  }
  return notes;
}

function configure(output) {
  version();
  const pubkey = process.env.WORKDOVE_UPDATE_PUBKEY?.trim() || appConfig.plugins?.updater?.pubkey;
  if (!pubkey || !/^[A-Za-z0-9+/]+={0,2}$/.test(pubkey)
      || !/^untrusted comment: [^\r\n]+\r?\n[A-Za-z0-9+/]+=*\s*$/.test(Buffer.from(pubkey, 'base64').toString('utf8'))) {
    throw new Error('Set WORKDOVE_UPDATE_PUBKEY to the contents of the Tauri signer .pub file.');
  }
  const defaultEndpoint = process.env.GITHUB_REPOSITORY
    ? repositoryUrl() + '/releases/latest/download/latest.json'
    : appConfig.plugins?.updater?.endpoints?.[0];
  const url = secureUrl(process.env.WORKDOVE_UPDATE_URL || defaultEndpoint);
  const config = {
    bundle: { createUpdaterArtifacts: true },
    plugins: { updater: { pubkey, endpoints: [url], requireSignedVersion: true } },
  };
  fs.writeFileSync(output, JSON.stringify(config, null, 2) + '\n');
}

function oneFile(directory, pattern, versionPart) {
  const names = fs.readdirSync(directory).filter(name =>
    name.replace(/[\s_]+/g, '-').startsWith(productSlug) &&
    pattern.test(name) && (!versionPart || name.includes(versionPart)));
  if (names.length !== 1) throw new Error('Expected exactly one ' + pattern + ' artifact in ' + directory);
  return path.join(directory, names[0]);
}

function stage(rustTarget, output) {
  const versionPart = '_' + version() + '_';
  const target = targets.find(entry => entry.rust === rustTarget);
  if (!target) throw new Error('Unsupported Rust target: ' + rustTarget);
  const bundle = path.join(root, 'src-tauri', 'target', rustTarget, 'release', 'bundle');
  const mac = target.platform.startsWith('darwin');
  const directory = mac ? 'macos' : 'nsis';
  const updater = oneFile(path.join(bundle, directory), mac ? /\.app\.tar\.gz$/ : /-setup\.exe$/, mac ? undefined : versionPart);
  const files = [[directory, updater], [directory, updater + '.sig']];
  if (mac) files.push(['dmg', oneFile(path.join(bundle, 'dmg'), /\.dmg$/, versionPart)]);
  for (const [folder, source] of files) {
    const destination = path.join(output, folder);
    fs.mkdirSync(destination, { recursive: true });
    fs.copyFileSync(source, path.join(destination, path.basename(source)));
  }
}

function collect(input, output) {
  const currentVersion = version();
  const tag = 'v' + currentVersion;
  const download = repositoryUrl() + '/releases/download/' + tag + '/';
  const manifest = { version: currentVersion, notes: releaseNotes(currentVersion), pub_date: new Date().toISOString(), platforms: {} };
  fs.mkdirSync(output, { recursive: true });

  for (const target of targets) {
    const downloadDir = path.join(input, 'WorkDove-release-' + target.rust);
    const mac = target.platform.startsWith('darwin');
    const name = productSlug + '-' + currentVersion + '-' + target.label;
    const updaterName = name + (mac ? '.app.tar.gz' : '-setup.exe');
    const updater = oneFile(path.join(downloadDir, mac ? 'macos' : 'nsis'), mac ? /\.app\.tar\.gz$/ : /-setup\.exe$/);
    const signature = fs.readFileSync(updater + '.sig', 'utf8').trim();
    const signedComment = Buffer.from(signature, 'base64').toString('utf8').split(/\r?\n/)
      .find(line => line.startsWith('trusted comment:'));
    if (!signedComment?.split('\t').includes('version:' + currentVersion)) {
      throw new Error('The signature must bind version ' + currentVersion + ': ' + updater);
    }
    fs.copyFileSync(updater, path.join(output, updaterName));
    fs.copyFileSync(updater + '.sig', path.join(output, updaterName + '.sig'));
    if (mac) fs.copyFileSync(oneFile(path.join(downloadDir, 'dmg'), /\.dmg$/), path.join(output, name + '.dmg'));
    manifest.platforms[target.platform] = { url: download + updaterName, signature };
  }
  fs.writeFileSync(path.join(output, 'latest.json'), JSON.stringify(manifest, null, 2) + '\n');
}

try {
  const [, , action, input, output] = process.argv;
  if (action === 'config' && input) configure(input);
  else if (action === 'validate-notes') releaseNotes(version());
  else if (action === 'stage' && input && output) stage(input, output);
  else if (action === 'collect' && input && output) collect(input, output);
  else throw new Error('Usage: updater-release.cjs config <file>, validate-notes, stage <target> <dir> or collect <artifacts> <release-directory>');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
