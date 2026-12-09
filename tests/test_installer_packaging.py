"""NSIS structure and packaging integration with an optional compiler smoke test."""
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import unittest
import uuid
from unittest import mock
import zipfile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
import release
import publish_release


class InstallerPackagingTests(unittest.TestCase):
    def stage(self, root):
        stage = root / "stage"
        stage.mkdir()
        for name, content in {"MaaPetit.exe": b"MZ-runtime", "interface.json": b'{"version":"0.2.2"}',
                              "python/python.exe": b"runtime", "python/module.py": b"pass", "python/__pycache__/bad.pyc": b"bad",
                              "debug/old.log": b"bad", "cache/image.png": b"bad", "config/user.json": b"bad",
                              "logs/old.log": b"bad", "client.pdb": b"bad"}.items():
            path = stage / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(content)
        return stage

    def test_nsis_is_unicode_user_writable_and_preserves_data(self):
        raw = (ROOT / "build/installer/maapetit.nsi").read_bytes()
        self.assertTrue(raw.startswith(b"\xef\xbb\xbfUnicode true"))
        text = raw.decode("utf-8-sig")
        for expected in ('!include "MUI2.nsh"', 'MUI_LANGUAGE "SimpChinese"', 'MUI_LANGUAGE "English"',
                         'RequestExecutionLevel user', 'InstallDir "$LOCALAPPDATA\\Programs\\MaaPetit"',
                         'Function .onVerifyInstDir', '"$TEMP"', '"$PROGRAMFILES64"', 'Process32FirstW',
                         'WriteRegStr HKCU', '"InstallLocation"', '"DisplayVersion"', 'Section /o "$(Desktop)"',
                         'IfSilent keep_data', 'MB_DEFBUTTON2', '"${UNINSTALL_FILES}"'):
            self.assertIn(expected, text)
        self.assertNotIn('RMDir /r "$INSTDIR"', text)
        self.assertNotIn('RequestExecutionLevel admin', text)
        self.assertIn('SectionIn RO', text)
        safe_directory = text.split('!macro SafeDirectory PREFIX', 1)[1].split('!macroend', 1)[0]
        self.assertIn('!if "${PREFIX}" == "un."', safe_directory)
        self.assertIn('${un.GetRoot} "$0" $1', safe_directory)
        self.assertEqual(safe_directory.count('${GetRoot} "$0" $1'), 1)
        self.assertIn('OpenProcess(i 0x1000', text)
        self.assertIn('QueryFullProcessImageNameW', text)
        self.assertIn('python.exe', text)
        self.assertIn('pythonw.exe', text)
        self.assertIn('static file whitelist', text)
        self.assertNotRegex(text, r'(?m)^\s*GetFullPathName\s')
        self.assertIn('!insertmacro DefineNormalizePath ""', text)
        self.assertIn('!insertmacro DefineNormalizePath "un."', text)
        self.assertIn('Call ${PREFIX}NormalizePath', safe_directory)
        self.assertIn('PathGetDriveNumberW(w r4)', safe_directory)
        self.assertIn('GetFullPathNameW(w r0, i ${NSIS_MAX_STRLEN}, w .r2, p 0)', text)
        reject_tree = text.split('!macro RejectTree PREFIX DIR', 1)[1].split('!macroend', 1)[0]
        self.assertIn('Call ${PREFIX}NormalizePath', reject_tree)
        self.assertIn('GetLongPathNameW(w r4', reject_tree)
        self.assertIn('GetShortPathNameW(w r4', reject_tree)
        self.assertNotRegex(reject_tree, r'\+[0-9]+')
        check_running = text.split('!macro CheckRunning PREFIX', 1)[1].split('!macroend', 1)[0]
        self.assertIn('Call ${PREFIX}NormalizePath', check_running)
        self.assertIn('StrCmp $R0 "" free_python_length', check_running)
        self.assertIn('IntOp $R2 $R2 - 1', check_running)
        self.assertIn('StrCmp $R3 "\\" python_path_normalized', check_running)
        self.assertIn('StrCmp $R0 $R3 python_found', check_running)
        self.assertNotIn('lstrcmpiW', check_running)
        on_init = text.split('Function .onInit', 1)[1].split('FunctionEnd', 1)[0]
        self.assertNotIn('ReadRegStr $0 HKCU "Software\\MaaPetit" "InstallDir"', on_init)

    def test_build_uses_clean_stage_and_a_file_specific_uninstaller(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            stage = self.stage(root)
            output = root / "artifacts/setup.exe"

            def compile_fixture(command, **kwargs):
                self.assertTrue(kwargs["check"])
                definitions = dict(arg[2:].split("=", 1) for arg in command if arg.startswith("/D"))
                install = Path(definitions["INSTALL_FILES"]).read_text(encoding="utf-8-sig")
                uninstall = Path(definitions["UNINSTALL_FILES"]).read_text(encoding="utf-8-sig")
                self.assertIn('File "/oname=MaaPetit.exe"', install)
                self.assertNotIn('$INSTDIR\\.', install)
                self.assertTrue(install.startswith('SetOutPath "$INSTDIR"\nFile '))
                root_block = install.split('SetOutPath "$INSTDIR\\python"')[0]
                self.assertIn('File "/oname=MaaPetit.exe"', root_block)
                self.assertIn('File "/oname=interface.json"', root_block)
                self.assertEqual(install.count('SetOutPath "$INSTDIR"'), 1)
                self.assertEqual(install.count('SetOutPath "$INSTDIR\\python"'), 1)
                self.assertEqual(install.count('SetOutPath '), 2)
                self.assertIn('Delete "$INSTDIR\\python\\python.exe"', uninstall)
                self.assertIn('RMDir "$INSTDIR\\python"', uninstall)
                self.assertNotIn('RMDir /r', uninstall)
                for forbidden in ('__pycache__', 'debug\\', 'config\\', 'cache\\', 'logs\\', '.pdb'):
                    self.assertNotIn(forbidden, install)
                    self.assertNotIn(forbidden, uninstall)
                self.assertEqual(definitions["APP_VERSION"], '0.2.2')
                Path(definitions["OUTPUT_FILE"]).write_bytes(b"MZ-fixture-installer-not-a-real-build")
            with mock.patch.object(release.subprocess, "run", side_effect=compile_fixture):
                self.assertEqual(
                    release.build_installer(stage, "0.2.2", output, makensis_path=Path("fake-makensis.exe")),
                    output.resolve(),
                )

    def test_modes_require_compiler_or_skip_and_checksum_optional_installer(self):
        for mode, compiler in (("auto", None), ("skip", None), ("auto", Path("fake.exe")), ("required", Path("fake.exe"))):
            with self.subTest(mode=mode, compiler=compiler), tempfile.TemporaryDirectory() as temp:
                root = Path(temp)
                stage = self.stage(root)
                executable = root / 'mxu.exe'
                executable.write_bytes(b'MZ-fixture-client')
                (root / "interface.json").write_text('{"version":"0.2.2"}')
                source = root / "source.py"
                source.write_text('pass')

                def installer(_stage, _version, output, **_kwargs):
                    output.write_bytes(b"MZ-mocked")
                    return output
                with mock.patch.object(release, "ROOT", root), mock.patch.object(release, "find_makensis", return_value=compiler), \
                        mock.patch.object(release, "verify_source", return_value=[source]), mock.patch.object(release, "prepare", return_value=stage), \
                        mock.patch.object(release, "collect_dependency_licenses"), mock.patch.object(release, "build_installer", side_effect=installer) as build:
                    release.package(executable, installer_mode=mode)
                    sums = (root / "artifacts/MaaPetit-v0.2.2-SHA256SUMS.txt").read_text()
                    self.assertEqual('-setup.exe' in sums, compiler is not None)
                    self.assertEqual(build.call_count, int(compiler is not None))
        with mock.patch.object(release, "find_makensis", return_value=None):
            with self.assertRaisesRegex(FileNotFoundError, 'required'):
                release.package(Path('missing.exe'), installer_mode="required")

    @unittest.skipUnless(release.find_makensis() is not None, "NSIS makensis not installed")
    def test_real_makensis_compiles_nsis_when_available(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            stage = root / "stage"
            stage.mkdir()
            (stage / "MaaPetit.exe").write_bytes(b"MZ-fixture")
            (stage / "interface.json").write_text('{"version":"0.2.2"}', encoding="utf-8")
            (stage / "python").mkdir()
            (stage / "python" / "python.exe").write_bytes(b"MZ-python-fixture")
            output = root / "artifacts" / "MaaPetit-setup.exe"

            result = release.build_installer(stage, "0.2.2", output)

            self.assertEqual(result, output.resolve())
            self.assertTrue(output.is_file())
            self.assertGreater(output.stat().st_size, 0)

    @unittest.skipUnless(release.find_makensis() is not None, "NSIS makensis not installed")
    def test_real_makensis_verify_directory_accepts_nonexistent_and_rejects_unsafe(self):
        # Compile the production macros, not a Python reimplementation of their policy.
        text = (ROOT / "build/installer/maapetit.nsi").read_text(encoding="utf-8-sig")
        macros = {
            match.group(1): match.group(0)
            for match in re.finditer(r"(?ms)^!macro (\w+)[^\n]*\n.*?^!macroend[^\S\n]*$", text)
        }
        macro_names = ("DefineNormalizePath", "RejectNormalizedTree", "RejectTree", "SafeDirectory")
        definitions = "\n".join(macros[name] for name in macro_names if name in macros)
        normalize_instances = (
            '!insertmacro DefineNormalizePath ""\n!insertmacro DefineNormalizePath "un."'
            if "DefineNormalizePath" in macros else ""
        )
        suffix = "MaaPetit-nonexistent-test-" + uuid.uuid4().hex
        cases = [
            ("default_new", f"$LOCALAPPDATA\\Programs\\{suffix}", True),
            ("alternate_drive_new", f"D:\\{suffix}", True),
            ("unicode_new", f"E:\\星布谷地\\{suffix}", True),
            ("trailing_separator", f"D:\\Games\\{suffix}\\", True),
            ("forward_separators", f"D:/Games/{suffix}", True),
            ("safe_parent", f"D:\\Games\\sub\\..\\{suffix}", True),
            ("spaces_and_parentheses", f'D:\\Games\\Name (space)\\{suffix}', True),
            ("temp_sibling", f"$TEMP-safe\\{suffix}", True),
            ("empty", "", False),
            ("system_drive_root", "C:\\", False),
            ("alternate_drive_root", "D:\\", False),
            ("bare_drive", "D:", False),
            ("drive_relative", "D:MaaPetit", False),
            ("relative", "MaaPetit", False),
            ("unc", "\\\\server\\share\\MaaPetit", False),
            ("invalid_drive_letter", "1:\\MaaPetit", False),
            ("parent_to_root", "D:\\foo\\..", False),
            ("temp_root", "$TEMP", False),
            ("temp_child", "$TEMP\\MaaPetit", False),
            ("program_files_root", "$PROGRAMFILES", False),
            ("program_files_child", "$PROGRAMFILES\\MaaPetit", False),
            ("program_files64_root", "$PROGRAMFILES64", False),
            ("program_files64_child", "$PROGRAMFILES64\\MaaPetit", False),
            ("windows_root", "$WINDIR", False),
            ("windows_child", "$WINDIR\\MaaPetit", False),
            ("parent_into_windows", "C:\\Program Files\\..\\Windows\\MaaPetit", False),
        ]
        statements = []
        absent_labels = []
        for label, candidate, _accepted in cases:
            # NSIS sanitizes '/' out of its special $INSTDIR variable on assignment.
            # Exercise the real lexical helper first for raw forward-slash input.
            assignment = [f'  StrCpy $INSTDIR "{candidate}"']
            if label == "forward_separators" and "DefineNormalizePath" in macros:
                assignment = [f'  Push "{candidate}"', '  Call ${PREFIX}NormalizePath', '  Pop $INSTDIR']
            if _accepted:
                absent_labels.append(label + '_absent')
                assignment.extend([
                    '  ${If} ${FileExists} "$INSTDIR\\."',
                    f'    FileWrite $R9 "{label}_absent:PRESENT$\\r$\\n"',
                    '  ${Else}', f'    FileWrite $R9 "{label}_absent:ABSENT$\\r$\\n"',
                    '  ${EndIf}',
                ])
            statements.extend([
                *assignment,
                '  ClearErrors',
                '  Call ${PREFIX}VerifyDirectory',
                '  ${If} ${Errors}',
                f'    FileWrite $R9 "{label}:REJECT$\\r$\\n"',
                '  ${Else}',
                f'    FileWrite $R9 "{label}:ACCEPT$\\r$\\n"',
                '  ${EndIf}',
            ])

        # Exercise actual long/short aliases when Windows supplies them (including
        # unchanged paths on volumes with 8.3 name creation disabled).
        alias_labels = []
        for folder in ("TEMP", "PROGRAMFILES", "PROGRAMFILES64", "WINDIR"):
            for spelling in ("Long", "Short"):
                label = f'{folder.lower()}_{spelling.lower()}_alias'
                alias_labels.append(label)
                statements.extend([
                    f'  StrCpy $R8 "${folder}"',
                    f"  System::Call 'kernel32::Get{spelling}PathNameW(w R8, w .R7, i ${{NSIS_MAX_STRLEN}}) i.R6'",
                    '  ${If} $R6 > 0',
                    '  ${AndIf} $R6 < ${NSIS_MAX_STRLEN}',
                    f'    StrCpy $INSTDIR "$R7\\{suffix}"',
                    '    ClearErrors', '    Call ${PREFIX}VerifyDirectory',
                    '    ${If} ${Errors}',
                    f'      FileWrite $R9 "{label}:REJECT$\\r$\\n"',
                    '    ${Else}', f'      FileWrite $R9 "{label}:ACCEPT$\\r$\\n"',
                    '    ${EndIf}',
                    '  ${Else}', f'    FileWrite $R9 "{label}:API_ERROR$\\r$\\n"',
                    '  ${EndIf}',
                ])

        # Lexical normalization preserves caller registers and the incoming error
        # flag. VerifyDirectory instead explicitly replaces the flag with its result.
        helper_labels = []
        if "DefineNormalizePath" in macros:
            helper_labels = ['normalize_clean', 'normalize_error', 'normalize_registers',
                             'verify_clears_error', 'verify_registers', 'reject_registers']
            statements.extend([
                *[f'  StrCpy ${i} "sentinel-{i}"' for i in range(6)],
                f'  StrCpy $R8 "D:/Name (space)/literal$\\\"/{suffix}//"',
                '  ClearErrors', '  Push $R8', '  Call ${PREFIX}NormalizePath', '  Pop $R7',
                '  ${If} ${Errors}', '    FileWrite $R9 "normalize_clean:FAIL$\\r$\\n"',
                '  ${Else}',
                f'    ${{If}} $R7 == "D:\\Name (space)\\literal$\\\"\\{suffix}"',
                '      FileWrite $R9 "normalize_clean:PASS$\\r$\\n"',
                '    ${Else}', '      FileWrite $R9 "normalize_clean:FAIL$\\r$\\n"',
                '    ${EndIf}', '  ${EndIf}',
                '  SetErrors', '  Push $R8', '  Call ${PREFIX}NormalizePath', '  Pop $R7',
                '  ${If} ${Errors}', '    FileWrite $R9 "normalize_error:PASS$\\r$\\n"',
                '  ${Else}', '    FileWrite $R9 "normalize_error:FAIL$\\r$\\n"', '  ${EndIf}',
                '  FileWrite $R9 "normalize_registers:$0|$1|$2|$3|$4|$5$\\r$\\n"',
                f'  StrCpy $INSTDIR "D:\\{suffix}"', '  SetErrors', '  Call ${PREFIX}VerifyDirectory',
                '  ${If} ${Errors}', '    FileWrite $R9 "verify_clears_error:FAIL$\\r$\\n"',
                '  ${Else}', '    FileWrite $R9 "verify_clears_error:PASS$\\r$\\n"', '  ${EndIf}',
                '  FileWrite $R9 "verify_registers:$0|$1|$2|$3|$4|$5$\\r$\\n"',
                '  StrCpy $INSTDIR "$WINDIR\\MaaPetit"', '  Call ${PREFIX}VerifyDirectory',
                '  FileWrite $R9 "reject_registers:$0|$1|$2|$3|$4|$5$\\r$\\n"',
            ])

        with tempfile.TemporaryDirectory(prefix="maapetit-nsis-path-") as temp:
            root = Path(temp)
            executable = root / "verify-path.exe"
            source = root / "verify-path.nsi"
            source.write_text(
                '\n'.join([
                    'Unicode true', '!include "LogicLib.nsh"', '!include "FileFunc.nsh"',
                    'Name "MaaPetit directory validation test"',
                    f'OutFile "{release.nsis_string(str(executable))}"',
                    'RequestExecutionLevel user', 'SilentInstall silent', 'SilentUnInstall silent',
                    definitions, normalize_instances,
                    '!insertmacro SafeDirectory ""', '!insertmacro SafeDirectory "un."',
                    '!macro RunChecks PREFIX TAG', 'Function ${PREFIX}RunChecks',
                    '  FileOpen $R9 "$EXEDIR\\verify-${TAG}.txt" w',
                    *statements, '  FileClose $R9', 'FunctionEnd', '!macroend',
                    '!insertmacro RunChecks "" "install"', '!insertmacro RunChecks "un." "uninstall"',
                    'Section', '  Call RunChecks',
                    '  WriteUninstaller "$EXEDIR\\verify-un.exe"', 'SectionEnd',
                    'Section "Uninstall"', '  Call un.RunChecks', 'SectionEnd',
                ]) + '\n', encoding="utf-8-sig",
            )
            # Only this isolated harness is executed. No production installer or registry code.
            subprocess.run([str(release.find_makensis()), "/INPUTCHARSET", "UTF8", str(source)],
                           cwd=root, check=True, capture_output=True, text=True, timeout=30)
            subprocess.run([str(executable), "/S"], cwd=root, check=True, timeout=30)
            subprocess.run([str(root / "verify-un.exe"), "/S", f"_?={root}"],
                           cwd=root, check=True, timeout=30)
            for prefix in ("install", "uninstall"):
                actual = dict(line.split(":", 1) for line in
                              (root / f"verify-{prefix}.txt").read_text(encoding="ascii").splitlines())
                for label, _candidate, accepted in cases:
                    with self.subTest(prefix=prefix, path=label):
                        self.assertEqual(actual[label], "ACCEPT" if accepted else "REJECT")
                for label in alias_labels:
                    with self.subTest(prefix=prefix, alias=label):
                        self.assertEqual(actual[label], "REJECT")
                for label in absent_labels:
                    with self.subTest(prefix=prefix, absent=label):
                        self.assertEqual(actual[label], "ABSENT")
                for label in helper_labels:
                    with self.subTest(prefix=prefix, helper=label):
                        expected = '|'.join(f'sentinel-{i}' for i in range(6)) if 'registers' in label else 'PASS'
                        self.assertEqual(actual[label], expected)

    def test_zip_input_rejects_traversal_and_supports_a_wrapped_runtime(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            archive = root / "portable.zip"
            with zipfile.ZipFile(archive, 'w') as z:
                z.writestr('MaaPetit/MaaPetit.exe', b'MZ')
                z.writestr('MaaPetit/interface.json', '{"version":"0.2.2"}')
            with mock.patch.object(release, 'build_installer', return_value=root / 'setup.exe') as build:
                release.installer_from_input(archive)
                self.assertEqual(build.call_args.args[1], '0.2.2')
            for unsafe in ('../outside', '/absolute', 'C:/escape', '..\\escape'):
                with zipfile.ZipFile(archive, 'w') as z:
                    z.writestr(unsafe, 'bad')
                with self.assertRaisesRegex(ValueError, 'Unsafe'):
                    release.installer_from_input(archive)

    def test_compiler_discovery_honors_explicit_local_path_without_installing(self):
        with tempfile.TemporaryDirectory() as temp:
            compiler = Path(temp) / 'makensis.exe'
            compiler.write_bytes(b'MZ')
            with mock.patch.dict(os.environ, {'MAAPETIT_MAKENSIS': str(compiler)}):
                self.assertEqual(release.find_makensis(), compiler.resolve())

    def test_publish_requires_runtime_source_and_verifies_optional_setup(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            out = root / 'artifacts'
            out.mkdir()
            names = ['MaaPetit-v0.2.2-win-x86_64.zip', 'MaaPetit-v0.2.2-source.zip', 'MaaPetit-v0.2.2-win-x86_64-setup.exe']
            for name in names:
                (out / name).write_bytes(name.encode())
            sums = out / 'MaaPetit-v0.2.2-SHA256SUMS.txt'
            def write_sums(files):
                sums.write_text(''.join(f'{hashlib.sha256((out / name).read_bytes()).hexdigest()}  {name}\n' for name in files))
            with mock.patch.object(publish_release, 'ROOT', root):
                write_sums(names[:2]); self.assertEqual(len(publish_release.verify_packages('0.2.2')), 3)
                write_sums(names); self.assertEqual(len(publish_release.verify_packages('0.2.2')), 4)
                (out / names[2]).write_bytes(b'corrupt')
                with self.assertRaisesRegex(ValueError, 'checksum'):
                    publish_release.verify_packages('0.2.2')
                (out / names[2]).unlink()
                with self.assertRaises(OSError):
                    publish_release.verify_packages('0.2.2')
                sums.write_text(sums.read_text() + 'a' * 64 + '  unexpected.exe\n')
                with self.assertRaisesRegex(ValueError, 'only the optional'):
                    publish_release.verify_packages('0.2.2')

    def test_release_notes_and_ci_retain_portable_patch_and_installer_paths(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            (root / 'CHANGELOG.md').write_text('## [0.2.2]\n- updates\n')
            with mock.patch.object(publish_release, 'ROOT', root), mock.patch.dict(os.environ, {'GITHUB_REPOSITORY': 'example/MaaPetit'}):
                notes = publish_release.release_notes('0.2.2', 'v0.2.2', 'fixture')
            for suffix in ('-setup.exe', '-win-x86_64.zip', '.patch.zip'):
                self.assertIn(suffix, notes)
        workflow = (ROOT / '.github/workflows/build-windows.yml').read_text()
        self.assertIn('-InstallerMode Auto', workflow)
        self.assertNotIn('-InstallerMode Required', workflow)
        chinese_build = (ROOT / 'docs/zh-cn/develop/build.md').read_text(encoding='utf-8')
        english_build = (ROOT / 'docs/en-us/develop/build.md').read_text(encoding='utf-8')
        self.assertIn('静态文件白名单', chinese_build)
        self.assertIn('卸载', chinese_build)
        self.assertIn('static file whitelist', english_build.lower())
        self.assertIn('uninstall', english_build.lower())


if __name__ == '__main__':
    unittest.main()
