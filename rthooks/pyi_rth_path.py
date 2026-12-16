r"""
PyInstaller runtime hook — prepend _MEIPASS to PATH so bundled binaries
(ffmpeg, ffprobe) are found by subprocess calls that use bare command names.
"""
import os
import sys

if getattr(sys, 'frozen', False) and hasattr(sys, '_MEIPASS'):
    os.environ['PATH'] = sys._MEIPASS + os.pathsep + os.environ.get('PATH', '')
