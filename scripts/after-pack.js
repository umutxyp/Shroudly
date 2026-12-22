/*
 * electron-builder afterPack hook.
 *
 * macOS: without a Developer ID, electron-builder leaves Electron's original
 * ad-hoc signature, which no longer matches the renamed and modified bundle.
 * Apple Silicon then refuses to open the app ("is damaged"). Re-sign the whole
 * bundle ad hoc so it opens after the usual unidentified-developer prompt.
 * Skipped off macOS (codesign is unavailable) and when a real identity is set.
 * electron-builder switches Electron's fuses off after this hook (package.json
 * electronFuses: no running as plain Node.js, no NODE_OPTIONS, no --inspect),
 * which changes the framework once more; its resetAdHocDarwinSignature signs
 * the bundle ad hoc again after that.
 *
 * Windows: stamp Shroudly.exe with our icon and version info. electron-builder
 * normally does this with rcedit, which needs Wine off Windows, so
 * signAndEditExecutable is off and we patch the resources here in pure JS.
 * Without it the exe, taskbar button and shortcuts show Electron's icon and
 * Windows calls the app "Electron".
 *
 * Windows ARM64: since 7-Zip 23, the 7-Zip electron-builder packs the
 * installer's payload with gives ARM64 executables (every .exe and .dll of the
 * arm64 build) an ARM64 branch filter, which the extractor inside the NSIS
 * installer does not know: it skips those files and still reports success, so
 * the app is installed without Shroudly.exe or a single DLL. The BCJ filter is
 * forced instead (electron-builder's ELECTRON_BUILDER_7Z_FILTER, read when the
 * payload is archived, after this hook): every extractor knows it, and it is
 * what x64 executables get anyway. scripts/ci-windows-install-test.js installs
 * both installers on their own machines and fails if anything is missing.
 *
 * Linux: Electron goes in as shroudly-bin and shroudly is the launcher in
 * front of it (scripts/linux-launcher.js), which says which system library
 * is missing and installs it instead of the start ending without a word.
 * electron-builder flips Electron's fuses after this hook, in the file named
 * shroudly, which is the launcher by then: so they are flipped here first,
 * with electron-builder's own settings and code, in Electron itself, and its
 * later step is skipped for this packager.
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const LANG_EN_US = 1033;

function adHocSignMac(context) {
  if (process.platform !== 'darwin' || process.env.CSC_LINK || process.env.CSC_NAME) return;
  const app = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'inherit' });
  execFileSync('codesign', ['--verify', '--deep', '--strict', app], { stdio: 'inherit' });
  console.log(`  • ad-hoc signed  file=${path.basename(app)}`);
}

let linuxFuses;
async function linuxLauncher(context) {
  const packager = context.packager;
  const cfg = packager.config;
  const exe = path.join(context.appOutDir, packager.executableName);
  const real = `${packager.executableName}-bin`;
  if (linuxFuses === undefined) linuxFuses = cfg.electronFuses || null;
  if (linuxFuses) await packager.addElectronFuses(context, await packager.generateFuseConfig(linuxFuses));
  packager.doAddElectronFuses = async () => {};
  fs.renameSync(exe, path.join(context.appOutDir, real));
  // The download for older systems: the Compat build's is OldLinux (glibc
  // 2.17, 64-bit Intel/AMD only), OldLinux has none older.
  const name = String(cfg.linux && cfg.linux.artifactName || '');
  const older = name.includes('-Linux-Compat-') && require('electron-builder').Arch[context.arch] === 'x64' ? 'OldLinux' : '';
  require('./linux-launcher').write(context.appOutDir, {
    real,
    deps: { deb: cfg.deb && cfg.deb.depends, rpm: cfg.rpm && cfg.rpm.depends, pacman: cfg.pacman && cfg.pacman.depends },
    older,
  });
  console.log(`  • launcher in front of ${real}  older=${older || '-'}`);
}

exports.default = async function afterPack(context) {
  if (context.electronPlatformName === 'darwin') return adHocSignMac(context);
  if (context.electronPlatformName === 'linux') return linuxLauncher(context);
  if (context.electronPlatformName !== 'win32') return;
  if (!process.env.ELECTRON_BUILDER_7Z_FILTER) process.env.ELECTRON_BUILDER_7Z_FILTER = 'BCJ';

  const { NtExecutable, NtExecutableResource, Data, Resource } = await import('resedit');
  const info = context.packager.appInfo;
  const exePath = path.join(context.appOutDir, `${info.productFilename}.exe`);
  const icoPath = path.join(context.packager.projectDir, 'public', 'icon.ico');

  const exe = NtExecutable.from(fs.readFileSync(exePath), { ignoreCert: true });
  const res = NtExecutableResource.from(exe);

  const icons = Data.IconFile.from(fs.readFileSync(icoPath)).icons.map((i) => i.data);
  const groups = Resource.IconGroupEntry.fromEntries(res.entries);
  if (groups.length === 0) throw new Error(`[after-pack] no icon group in ${exePath}`);
  for (const g of groups) Resource.IconGroupEntry.replaceIconsForResource(res.entries, g.id, g.lang, icons);

  const [version] = Resource.VersionInfo.fromEntries(res.entries);
  if (!version) throw new Error(`[after-pack] no version info in ${exePath}`);
  const [major, minor, patch] = info.version.split(/[.-]/).map((n) => parseInt(n, 10) || 0);
  version.setFileVersion(major, minor, patch, 0, LANG_EN_US);
  version.setProductVersion(major, minor, patch, 0, LANG_EN_US);
  const strings = {
    CompanyName: info.companyName || 'Codeshare Technology Ltd',
    FileDescription: info.productName,
    ProductName: info.productName,
    InternalName: info.productName,
    OriginalFilename: `${info.productFilename}.exe`,
    LegalCopyright: info.copyright,
    FileVersion: info.version,
    ProductVersion: info.version,
  };
  for (const lang of version.getAllLanguagesForStringValues()) version.setStringValues(lang, strings);
  version.outputToResourceEntries(res.entries);

  res.outputResource(exe);
  fs.writeFileSync(exePath, Buffer.from(exe.generate()));
  console.log(`  • stamped icon + version info  file=${path.basename(exePath)}`);
};
