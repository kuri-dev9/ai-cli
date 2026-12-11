import { app, dialog } from 'electron';

/**
 * 설치한 데스크톱 앱의 자동 업데이트.
 *
 * 빌드 설정의 `publish`(GitHub 저장소)에서 가장 최근의 정식 릴리스를 찾아, 지금보다
 * 새 버전이면 뒤에서 받아 두고 "지금 다시 시작" 을 묻는다. 나중을 고르면 다음에
 * 앱을 끌 때 설치된다. 릴리스에는 빌드가 만든 `latest.yml`, 설치 파일, `.blockmap` 이
 * 함께 올라가 있어야 한다.
 *
 * Windows(NSIS) 설치본에서만 켠다. macOS 는 서명·공증 없이는 업데이트가 설치되지 않고,
 * 개발 실행(`app.isPackaged === false`)에는 확인할 릴리스 설정이 없다.
 * `CLOUDCLI_DISABLE_AUTO_UPDATE=1` 이면 끈다.
 */

const FIRST_CHECK_DELAY_MS = 15_000;
const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

export function isAutoUpdateSupported() {
  return app.isPackaged
    && process.platform === 'win32'
    && process.env.CLOUDCLI_DISABLE_AUTO_UPDATE !== '1';
}

export class AutoUpdateController {
  /** @param {{ getWindow: () => Electron.BrowserWindow | null | undefined }} options */
  constructor({ getWindow }) {
    this.getWindow = getWindow;
    this.updater = null;
    this.timer = null;
    this.downloadedVersion = null;
    this.promptedVersion = null;
  }

  /**
   * 받아 둔 업데이트가 이번 종료 때 설치되는지. 로컬 서버가 이 앱의 실행 파일로 돌고
   * 있어, 이때는 "서버 계속 켜 두기" 설정이어도 서버를 꺼야 설치기가 파일을 바꿀 수 있다.
   */
  hasPendingInstall() {
    return Boolean(this.downloadedVersion);
  }

  async start() {
    if (!isAutoUpdateSupported()) return;
    // electron-updater 는 CommonJS 라 기본 내보내기에서 꺼낸다.
    const { default: electronUpdater } = await import('electron-updater');
    const updater = electronUpdater.autoUpdater;
    updater.autoDownload = true;
    updater.autoInstallOnAppQuit = true;
    updater.logger = {
      info: (message) => console.log(`[AutoUpdate] ${message}`),
      warn: (message) => console.warn(`[AutoUpdate] ${message}`),
      error: (message) => console.error(`[AutoUpdate] ${message}`),
      debug: () => {},
    };
    // 확인·다운로드 실패(오프라인, 릴리스 없음 등)는 사용자를 막지 않는다. 기록만 남긴다.
    updater.on('error', (error) => {
      console.warn('[AutoUpdate] 업데이트 확인에 실패했습니다', error?.message || error);
    });
    updater.on('update-downloaded', (info) => {
      this.downloadedVersion = info?.version || 'unknown';
      void this.promptRestart(info?.version);
    });
    this.updater = updater;

    setTimeout(() => this.check(), FIRST_CHECK_DELAY_MS);
    this.timer = setInterval(() => this.check(), CHECK_INTERVAL_MS);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  check() {
    this.updater?.checkForUpdates().catch((error) => {
      console.warn('[AutoUpdate] 업데이트 확인에 실패했습니다', error?.message || error);
    });
  }

  async promptRestart(version) {
    // 같은 버전을 두 번 묻지 않는다(주기 확인이 같은 업데이트를 다시 알릴 수 있다).
    if (!version || this.promptedVersion === version) return;
    this.promptedVersion = version;
    const window = this.getWindow() || undefined;
    const { response } = await dialog.showMessageBox(window, {
      type: 'info',
      title: '업데이트 준비됨',
      message: `새 버전 ${version} 을(를) 받았습니다.`,
      detail: '지금 다시 시작하면 설치됩니다. 나중을 고르면 앱을 끌 때 설치됩니다.',
      buttons: ['지금 다시 시작', '나중에'],
      defaultId: 0,
      cancelId: 1,
    });
    if (response !== 0) return;
    // isSilent=true: 설치 화면 없이 바꾸고, isForceRunAfter=true: 끝나면 앱을 다시 띄운다.
    this.updater.quitAndInstall(true, true);
  }
}
