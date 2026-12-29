"""Create a compact install ZIP and a separate, reproducible source ZIP."""
import argparse
import hashlib
import io
import json
import os
import re
import subprocess
import tempfile
import zipfile
from pathlib import Path, PurePosixPath

ROOT = Path(__file__).resolve().parents[1]
SLUG = "persona-manager"
MODULES = "art backup connections crop directory dom host jobs labels library lore main management png profile saves tags views worker zip".split()
SCRIPT_NAMES = ["dist/" + name + ".js" for name in MODULES]
INDEX = "locales/index.json"
MAX_LOCALE_BYTES = 256 * 1024


def require(condition, message):
    if not condition:
        raise ValueError(message)


def read_file(name):
    path = ROOT.joinpath(*PurePosixPath(name).parts)
    require(path.is_file() and not path.is_symlink() and path.resolve() == path,
            "Expected regular project file " + name)
    require(path.name in {p.name for p in path.parent.iterdir()}, "Case mismatch " + name)
    if name.startswith("locales/"):
        require("locales" in {p.name for p in ROOT.iterdir()}, "Case mismatch locales/")
        with path.open("rb") as stream:
            data = stream.read(MAX_LOCALE_BYTES + 1)
        require(len(data) <= MAX_LOCALE_BYTES, name + " exceeds 256 KiB")
        return data
    return path.read_bytes()


def locale_json(name, data):
    def unique(pairs):
        result = {}
        for key, value in pairs:
            require(key not in result, "Duplicate key " + repr(key))
            result[key] = value
        return result

    try:
        return json.loads(data.decode("utf-8-sig"), object_pairs_hook=unique)
    except (ValueError, RecursionError) as error:
        raise ValueError(f"{name}: {error}") from error


def locale_paths(data):
    # 语言代码也是 Windows 和 Linux 共用的文件名。只打包登记过的文件，避免夹带翻译草稿。
    rows = locale_json(INDEX, data)
    require(isinstance(rows, list), INDEX + " must contain an array")
    ids = set()
    for n, row in enumerate(rows):
        where = f"{INDEX}[{n}]"
        require(isinstance(row, dict) and set(row) == {"id", "name"}, where + " needs id and name")
        code, name = row["id"], row["name"]
        require(isinstance(code, str) and len(code) <= 40 and re.fullmatch(r"[a-z]{2,3}(?:-[a-z0-9]{2,8})*", code)
                and code not in {"aux", "con", "nul", "prn", "auto"}, where + " has an invalid language id")
        require(code not in ids, where + " duplicates " + code)
        require(isinstance(name, str) and name.strip() and len(name.encode("utf-16-le")) <= 128,
                where + " needs a display name up to 64 UTF-16 units")
        ids.add(code)
    require({"en", "zh-cn"} <= ids, INDEX + " must include en and zh-cn")
    return [INDEX, "locales/en.json", *("locales/" + code + ".json" for code in sorted(ids - {"en"}))]


def check_locales(files, report=False):
    require(locale_paths(files[INDEX]) == LOCALES, "Language list changed during packaging")
    base = locale_json("locales/en.json", files["locales/en.json"])
    require(isinstance(base, dict) and base, "locales/en.json needs a non-empty translation object")
    for path in LOCALES[1:]:
        labels = base if path == "locales/en.json" else locale_json(path, files[path])
        require(isinstance(labels, dict) and labels, path + " needs a non-empty translation object")
        for key, text in labels.items():
            where = f"{path} [{key!r}]"
            require(key in base and key.strip(), where + " is an unknown translation key")
            require(isinstance(text, str) and text.strip(), where + " needs a non-empty string")
            require(sorted(re.findall(r"{{[^{}]+}}", text)) == sorted(re.findall(r"{{[^{}]+}}", base[key])),
                    where + " has different placeholders")
        missing = base.keys() - labels.keys()
        if path == "locales/zh-cn.json" and missing:
            raise ValueError(path + " missing: " + ", ".join(sorted(missing)))
        if report:
            print(f"{path}: {len(labels)}/{len(base)}")


try:
    LOCALES = locale_paths(read_file(INDEX))
except (OSError, ValueError) as error:
    if __name__ == "__main__":
        raise SystemExit(str(error)) from error
    raise

COMMON = ["manifest.json", "ui.css", "LICENSE", "README.md", *LOCALES]
RUNTIME = [*COMMON, *SCRIPT_NAMES]
SOURCES = ["src/" + name + ".ts" for name in MODULES]
TESTS = ["tests/" + name + ".mjs" for name in
         "art.test backup.test card.test connections.test demo example fixtures gallery.test host.test labels.test lore.test png.test portrait.test tags.test theme.test ui.test zip.test".split()]
SOURCE = [*COMMON, *SOURCES, *TESTS, ".gitattributes", ".gitignore", "tsconfig.json",
          "tools/package.py", "tools/check-modules.mjs", "tests/package_test.py", "package.json", "package-lock.json"]
FULL = [*SOURCE, *SCRIPT_NAMES]


def gather():
    files = {name: read_file(name) for name in FULL}
    check_locales(files)
    require(len({n.casefold() for n in FULL}) == len(FULL), "Duplicate path")
    manifest = json.loads(files["manifest.json"])
    require(manifest["js"] in SCRIPT_NAMES and manifest["css"] == "ui.css", "Manifest path")
    pkg, locked = (json.loads(files[p]) for p in ("package.json", "package-lock.json"))
    version = manifest["version"]
    require(version == pkg["version"] == locked["version"] == locked["packages"][""]["version"]
            and re.fullmatch(r"\d+\.\d+\.\d+", version),
            "Version mismatch")
    require(pkg["license"] == locked["packages"][""]["license"] == "SEE LICENSE IN LICENSE"
            and pkg["name"] == SLUG and not pkg.get("dependencies"), "Package metadata")
    require(files["LICENSE"].splitlines()[:2] == [
        b"MIT + NO CLAUDE License (MITNC-1.0)",
        b"SPDX-License-Identifier: LicenseRef-MITNC-1.0",
    ], "License mismatch")
    pin = pkg["devDependencies"]["typescript"]
    compiler = ROOT / "node_modules/typescript/bin/tsc"
    require(compiler.is_file(), "First run npm ci --include=dev --ignore-scripts and npm run check")
    require(re.fullmatch(r"\d+\.\d+\.\d+", pin)
            and locked["packages"][""]["devDependencies"] == pkg["devDependencies"]
            and locked["packages"]["node_modules/typescript"]["version"] == pin
            and json.loads((compiler.parents[1] / "package.json").read_bytes())["version"] == pin,
            "TypeScript versions differ across package.json, package-lock.json and node_modules")
    require(set(manifest["hooks"].values()) <= set(re.findall(
        r"export function (\w+)\(", files[manifest["js"]].decode("utf-8"))), "Missing lifecycle function")
    require(set(RUNTIME).intersection(SOURCE) == set(COMMON), "Install and source contents overlap")
    # 只用即将进入源码包的文件重编，防止本机额外的声明文件掩盖缺失的依赖。
    with tempfile.TemporaryDirectory(prefix="persona-build-") as temp:
        clean = Path(temp)
        for name in SOURCE:
            path = clean / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(files[name])
        dest = clean / "dist"
        subprocess.run(["node", str(compiler), "-p", "tsconfig.json"], cwd=clean, check=True)
        rebuilt = {"dist/" + f.relative_to(dest).as_posix(): f.read_bytes()
                   for f in dest.rglob("*") if f.is_file()}
        require(rebuilt == {s: files[s] for s in SCRIPT_NAMES}, "dist/ is stale. Run npm run check.")
        tool = pkg["devDependencies"]["terser"]
        require(re.fullmatch(r"\d+\.\d+\.\d+", tool)
                and locked["packages"]["node_modules/terser"]["version"] == tool
                and json.loads((ROOT / "node_modules/terser/package.json").read_bytes())["version"] == tool,
                "Terser versions differ across package.json, package-lock.json and node_modules")
        subprocess.run(["node", str(ROOT / "tools/check-modules.mjs"), str(clean), "--compact"], cwd=ROOT, check=True)
        # 最后用要给酒馆加载的字节再跑一遍。开发产物通过不能保证压缩产物也通过。
        result = subprocess.run(["node", "--test", "tests/*.test.mjs"], cwd=clean,
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        if result.returncode:
            raise RuntimeError(result.stdout.decode("utf-8", "replace"))
        for script in SCRIPT_NAMES:
            files[script] = (clean / script).read_bytes()
    return version, files


def archive(members, files):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as output:
        for path in sorted(members):
            info = zipfile.ZipInfo(SLUG + "/" + path, (2026, 1, 1, 0, 0, 0))
            info.create_system = 3
            info.external_attr = 0o100644 << 16
            output.writestr(info, files[path], compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)
    data = buf.getvalue()
    with zipfile.ZipFile(io.BytesIO(data)) as check:
        require(check.testzip() is None and len(check.namelist()) == len(members), "Invalid ZIP")
        for path in members:
            require(check.read(SLUG + "/" + path) == files[path], "Archive mismatch " + path)
    return data


def write_pair(outputs):
    # 先核对两份已有归档，再写任何新文件。只回滚本次独占新建的文件。
    fresh = {}
    for path, data in outputs.items():
        require(not path.is_symlink(), "Output is a link")
        if path.exists():
            require(path.is_file() and path.read_bytes() == data,
                    "Archive already exists with other contents. Use --out or bump the version.")
        else:
            fresh[path] = data
    created = []
    try:
        for path, data in fresh.items():
            with path.open("xb") as out:
                created.append((path, os.fstat(out.fileno())))
                out.write(data)
            require(path.read_bytes() == data, "Write verification failed")
    except BaseException:
        for path, stat in created:
            if path.exists() and os.path.samestat(path.lstat(), stat):
                path.unlink()
        raise
    for path, data in outputs.items():
        print(path.name, len(data), "bytes", hashlib.sha256(data).hexdigest())


def stage_git(repo, version, files):
    """Build two independent, fast-forward-only histories in an offline preview repository."""
    require(repo.name.endswith(".git") and repo.name != ".git" and not repo.is_symlink(),
            "Choose a separate preview directory ending in .git")
    repo = repo.resolve()
    marker = repo / "persona-manager-preview"
    new = not repo.exists()
    if new:
        repo.mkdir(parents=True)
    else:
        require(marker.is_file() and not marker.is_symlink() and marker.read_bytes() == b"preview-v1\n",
                "Refusing an existing repository outside this tool's control")

    # 不借用个人 Git 身份、钩子或远程地址。这个本地预演仓库没有网络操作。
    env = {k: v for k, v in os.environ.items() if not k.upper().startswith("GIT_")}
    env.update(GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL=os.devnull, GIT_ALLOW_PROTOCOL="",
               GIT_AUTHOR_NAME="Persona Manager build", GIT_AUTHOR_EMAIL="build@persona-manager.invalid",
               GIT_COMMITTER_NAME="Persona Manager build", GIT_COMMITTER_EMAIL="build@persona-manager.invalid")

    def git(*args, data=b""):
        cmd = ["git", "-c", "core.hooksPath=" + os.devnull, *args]
        return subprocess.run(cmd, cwd=repo, input=data, env=env, check=True,
                              stdout=subprocess.PIPE).stdout.decode("utf-8").strip()

    if new:
        git("init", "--quiet", "--bare", "--initial-branch=release", "--template=", ".")
        marker.write_bytes(b"preview-v1\n")
    require(git("rev-parse", "--is-bare-repository") == "true" and not git("remote")
            and git("symbolic-ref", "HEAD") == "refs/heads/release", "Expected offline preview repository")
    refs = dict(line.split() for line in git("for-each-ref", "--format=%(refname) %(objectname)").splitlines())
    heads = {"release": RUNTIME, "main": SOURCE}
    tags = {"release": "install-v" + version, "main": "v" + version}
    blobs = {p: git("hash-object", "-w", "--stdin", data=files[p]) for p in FULL}

    def tree(paths):
        subdirs, lines = {}, []
        for name, oid in paths.items():
            part, slash, rest = name.partition("/")
            if slash:
                subdirs.setdefault(part, {})[rest] = oid
            else:
                lines.append(f"100644 blob {oid}\t{part}\n")
        for name, group in subdirs.items():
            lines.append(f"040000 tree {tree(group)}\t{name}\n")
        return git("mktree", data="".join(lines).encode("ascii"))

    trees = {name: tree({p: blobs[p] for p in paths}) for name, paths in heads.items()}
    if refs:
        require(all("refs/heads/" + k in refs for k in heads), "Incomplete preview repository")
        last = json.loads(git("show", "refs/heads/release:manifest.json"))["version"]
        if last == version:
            for name in heads:
                ref = "refs/heads/" + name
                require(refs.get("refs/tags/" + tags[name]) == refs[ref]
                        and git("rev-parse", ref + "^{tree}") == trees[name],
                        "Version already exists with different content. Bump the version.")
            print("Already prepared", version)
            return
        require(tuple(map(int, last.split("."))) < tuple(map(int, version.split("."))),
                "Refusing to roll the local preview back")

    # 同一次事务前进两个分支和标签，避免只更新一半。两个分支互不继承对象历史。
    updates = ["start"]
    for name in heads:
        branch = "refs/heads/" + name
        old = refs.get(branch)
        parent = ["-p", old] if old else []
        commit = git("commit-tree", trees[name], *parent, "-m", f"Persona Manager {version} ({name})")
        updates.append(f"update {branch} {commit} {old}" if old else f"create {branch} {commit}")
        updates.append(f"create refs/tags/{tags[name]} {commit}")
    git("update-ref", "--stdin", data=("\n".join([*updates, "prepare", "commit"]) + "\n").encode("ascii"))
    print("Offline preview", repo, "release (default), main, " + ", ".join(tags.values()))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, default=ROOT / "releases")
    parser.add_argument("--git-dir", type=Path, help="Optional local-only bare preview ending in .git")
    parser.add_argument("--check-locales", action="store_true", help="Validate language packs only, without Node.js")
    args = parser.parse_args()
    if args.check_locales:
        try:
            check_locales({name: read_file(name) for name in LOCALES}, report=True)
        except (OSError, ValueError) as error:
            parser.error(str(error))
        return
    version, files = gather()
    args.out.mkdir(parents=True, exist_ok=True)
    stem = SLUG + "-" + version
    write_pair({args.out / (stem + ".zip"): archive(RUNTIME, files),
                args.out / (stem + "-source.zip"): archive(SOURCE, files)})
    if args.git_dir:
        stage_git(args.git_dir, version, files)


if __name__ == "__main__":
    main()
