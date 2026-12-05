const { execFileSync } = require('node:child_process');
const { mkdirSync } = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const folder = path.join(root, 'src-tauri', 'binaries');
const platforms = { darwin: 'apple-darwin', windows: 'pc-windows-msvc' };
mkdirSync(folder, { recursive: true });

for (const [os, platform] of Object.entries(platforms)) {
  for (const [goArch, arch] of [['arm64', 'aarch64'], ['amd64', 'x86_64']]) {
    const output = path.join(folder, 'workdove-host-' + arch + '-' + platform + (os === 'windows' ? '.exe' : ''));
    const flags = os === 'windows' ? '-s -w -H=windowsgui' : '-s -w';
    execFileSync('go', ['build', '-trimpath', '-ldflags=' + flags, '-o', output, 'NativeHost/main.go'], {
      cwd: root, env: { ...process.env, GOOS: os, GOARCH: goArch, CGO_ENABLED: '0' }, stdio: 'inherit'
    });
  }
}
