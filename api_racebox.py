"""
api_racebox.py — RaceBox cloud: login and session download.

Part of the API exposed to JavaScript (webview_api.WebviewAPI mixes it in):
its public methods are callable as window.pywebview.api.<method>.
"""
from __future__ import annotations

import logging
import threading

logger = logging.getLogger(__name__)


class RaceBoxMixin:
    # ── RaceBox cloud ─────────────────────────────────────────────────────────
    def racebox_login(self) -> dict:
        """Whether racebox.pro still knows this app's login (checked in a
        hidden window). Never asks for one: Download does that."""
        from racebox_downloader import RaceBoxSource, RaceBoxError
        src = RaceBoxSource()
        try:
            if src.login(interactive=False):
                return {'ok': True}
            return {'ok': False, 'error': 'Not logged in — "Download New Sessions" opens a '
                                          'racebox.pro window to log in.'}
        except RaceBoxError as e:
            return {'ok': False, 'error': str(e)}
        finally:
            src.close()

    # ── RaceBox session download ──────────────────────────────────────────────
    def download_racebox_sessions(self) -> None:
        """Start a background RaceBox download. Progress is pushed as events:
            racebox_log      {message}
            racebox_progress {value: 0-100, message}
            racebox_done     {ok, message, n_downloaded}
        """
        with self._thread_lock:
            if self._rb_thread and self._rb_thread.is_alive():
                return   # already running
            self._rb_cancel.clear()
            self._rb_thread = threading.Thread(
                target=self._run_racebox_bg, daemon=True)
            self._rb_thread.start()

    def cancel_racebox_download(self) -> None:
        self._rb_cancel.set()

    def _run_racebox_bg(self) -> None:
        def log(msg: str) -> None:
            self._push('racebox_log', message=msg)

        def progress(pct: float, msg: str = '') -> None:
            self._push('racebox_progress', value=pct, message=msg)

        def done(ok: bool, msg: str = '', n: int = 0) -> None:
            self._push('racebox_done', ok=ok, message=msg, n_downloaded=n)

        from racebox_downloader import RaceBoxSource, RaceBoxError, already_downloaded

        dest = self._config.racebox_path or self._config.telemetry_path
        if not dest:
            done(False, 'No RaceBox folder configured — set it in Settings.')
            return

        src = RaceBoxSource(cancel=self._rb_cancel, log=log)
        try:
            # Opens a window to log in only when racebox.pro asks for it
            log('Opening racebox.pro…')
            src.login()

            log('Fetching session list from racebox.pro…')
            sessions = src.list_sessions()
            if not sessions:
                done(True, 'No sessions found on racebox.pro.', 0)
                return

            new = [s for s in sessions if not already_downloaded(s, dest)]
            log(f'{len(sessions)} session(s) on server — {len(new)} new to download.')
            if not new:
                done(True, 'Already up to date.', 0)
                return

            downloaded = 0
            for i, sess in enumerate(new):
                if self._rb_cancel.is_set():
                    done(False, f'Cancelled after {downloaded} download(s).', downloaded)
                    return
                progress((i / len(new)) * 100, f'{i+1}/{len(new)}: {sess.label()}')
                if src.download(sess, dest):
                    downloaded += 1

            progress(100, 'Done.')
            done(True, f'{downloaded} of {len(new)} session(s) downloaded.', downloaded)

        except RaceBoxError as exc:
            done(False, str(exc))
        except Exception as exc:
            logger.exception('RaceBox download error')
            done(False, str(exc))
        finally:
            src.close()
