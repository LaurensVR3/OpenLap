"""The build-verification tooling: openlap/self_test.py (the app's --self-test mode)
and scripts/smoke_test_build.py / scripts/check_build_deps.py that drive it
from CI. Releases through 0.3.3 shipped without scipy and requests because
nothing checked the packaged build could import what it needs."""
import importlib.util
import json
from pathlib import Path

from openlap import self_test

ROOT = Path(__file__).resolve().parent.parent


def _load_script(name):
    spec = importlib.util.spec_from_file_location(name, ROOT / 'scripts' / f'{name}.py')
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


check_build_deps = _load_script('check_build_deps')
smoke_test_build = _load_script('smoke_test_build')


# ── self_test.run ──────────────────────────────────────────────────────────────

def _run_self_test(tmp_path, modules):
    report = tmp_path / 'report.json'
    code = self_test.run([str(report)] + modules)
    return code, json.loads(report.read_text(encoding='utf-8'))


def _built_export_page(tmp_path, monkeypatch):
    from openlap.export import canvas_export
    page = tmp_path / 'export_page'
    (page / 'assets').mkdir(parents=True)
    (page / 'export.html').write_text('<!DOCTYPE html>')
    (page / 'assets' / 'export-x.js').write_text('')
    monkeypatch.setattr(canvas_export, 'EXPORT_PAGE', str(page))


def test_self_test_passes_for_importable_modules(tmp_path, monkeypatch):
    _built_export_page(tmp_path, monkeypatch)
    code, report = _run_self_test(tmp_path, ['json', 'openlap.units', 'openlap.export.canvas_export'])
    assert code == 0 and report['ok'] is True
    assert report['failed_imports'] == {}
    assert report['export_page']['missing'] == []


def test_self_test_names_the_module_that_failed(tmp_path):
    code, report = _run_self_test(tmp_path, ['json', 'no_such_module_xyz'])
    assert code == 1 and report['ok'] is False
    assert list(report['failed_imports']) == ['no_such_module_xyz']
    assert 'No module named' in report['failed_imports']['no_such_module_xyz']


def test_self_test_fails_when_an_export_page_script_is_not_bundled(tmp_path, monkeypatch):
    from openlap.export import canvas_export
    monkeypatch.setattr(canvas_export, 'EXPORT_PAGE', str(tmp_path / 'nowhere'))
    code, report = _run_self_test(tmp_path, ['json'])
    assert code == 1
    assert 'export.html' in report['export_page']['missing']


def test_self_test_without_report_path_is_a_usage_error():
    assert self_test.run([]) == 2


# ── smoke_test_build module list ──────────────────────────────────────────────

def test_module_list_covers_every_source_module():
    mods = smoke_test_build.first_party_modules()
    assert 'openlap.__main__' not in mods         # the entry point itself
    assert {'openlap', 'openlap.self_test', 'openlap.api', 'openlap.api.backend',
            'openlap.telemetry.auto_sync', 'openlap.export.canvas_export'} <= set(mods)


def test_dependency_modules_use_import_names_not_distribution_names():
    mods = smoke_test_build.dependency_modules([])
    # Pillow imports under a different name.
    assert {'PIL', 'scipy', 'numpy'} <= set(mods)
    assert 'Pillow' not in mods and 'mpl_toolkits' not in mods


def test_dependency_modules_include_requested_extras():
    # Without PyInstaller installed (the test job) its name is only guessed
    # from the requirement, in the requirement's spelling.
    lower = lambda mods: {m.lower() for m in mods}
    assert 'pyinstaller' not in lower(smoke_test_build.dependency_modules([]))
    assert 'pyinstaller' in lower(smoke_test_build.dependency_modules(['package']))


# ── check_build_deps extras ────────────────────────────────────────────────────

def test_dependency_check_includes_extras(tmp_path):
    p = tmp_path / 'pyproject.toml'
    p.write_text('[project]\nname = "x"\ndependencies = ["numpy"]\n'
                 '[project.optional-dependencies]\n'
                 'dl = ["definitely-not-installed-pkg-xyz"]\n')
    assert check_build_deps.missing_dependencies(p) == []
    missing = check_build_deps.missing_dependencies(p, ('dl',))
    assert len(missing) == 1 and 'definitely-not-installed-pkg-xyz' in missing[0]


def _pyproject(tmp_path, deps):
    p = tmp_path / 'pyproject.toml'
    p.write_text('[project]\nname = "x"\ndependencies = [\n'
                 + ''.join(f'    "{d}",\n' for d in deps) + ']\n')
    return p


def test_dependency_check_reports_uninstalled_package(tmp_path):
    p = _pyproject(tmp_path, ['numpy', 'definitely-not-installed-pkg-xyz'])
    missing = check_build_deps.missing_dependencies(p)
    assert len(missing) == 1 and 'definitely-not-installed-pkg-xyz' in missing[0]


def test_dependency_check_reports_unsatisfied_version(tmp_path):
    assert check_build_deps.missing_dependencies(_pyproject(tmp_path, ['numpy>=999']))


def test_dependency_check_skips_other_platforms(tmp_path):
    p = _pyproject(tmp_path, ["definitely-not-installed-pkg-xyz; sys_platform == 'no-such-os'"])
    assert check_build_deps.missing_dependencies(p) == []


def test_real_pyproject_is_satisfied_in_dev_env():
    # The dev/test environment installs from pyproject.toml, so this also
    # catches the script mis-parsing the real file.
    assert check_build_deps.missing_dependencies(ROOT / 'pyproject.toml') == []


def test_write_json_atomic_never_leaves_a_half_written_file(tmp_path, monkeypatch):
    import json
    from openlap.utils import write_json_atomic
    target = tmp_path / 'cache.json'
    write_json_atomic(target, {'a': 1})

    class Boom:
        pass
    import pytest as _pytest
    with _pytest.raises(TypeError):
        write_json_atomic(target, {'a': Boom()})       # fails mid-serialisation
    assert json.loads(target.read_text()) == {'a': 1}  # old contents intact
    assert [p.name for p in tmp_path.iterdir()] == ['cache.json']
