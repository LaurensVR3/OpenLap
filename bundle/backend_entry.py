"""What the packaged backend runs: `python -m openlap`, as a script PyInstaller can build."""
import sys

from openlap.__main__ import main

if __name__ == '__main__':
    sys.exit(main())
