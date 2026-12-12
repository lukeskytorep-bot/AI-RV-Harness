#!/usr/bin/env python3
"""Reference model and source assertions for P2-06. NOT an execution of Rust/Tauri."""
from pathlib import Path
import hashlib, json, os, tempfile, time
SOURCE=Path(__file__).resolve().parents[1]/'src-tauri/src/storage.rs'
code=SOURCE.read_text()
for term in ('backup_marker_matches_source', 'pre_migration_source_fingerprints', '"format": 2', '"sourceFiles"', 'sha256_file(&copied)', 'fs::rename(&marker_temp, &marker)', 'database changed during backup'):
    assert term in code,term
assert 'if marker.is_file() {\n        return Ok(());\n    }' not in code

def digest(p):return hashlib.sha256(p.read_bytes()).hexdigest()
def fingerprints(src):
    result=[]
    for suffix in ('','-wal','-shm'):
        p=src.with_name(src.name+suffix)
        if p.is_file():result.append(dict(fileName=p.name,sha256=digest(p),sizeBytes=p.stat().st_size))
    assert result and result[0]['fileName']==src.name
    return result

def valid_marker(marker,root,expected,version):
    try:
        data=json.loads(marker.read_text())
        if data['format']!=2 or data['previousSchema']!=version or data['sourceFiles']!=expected:return False
        name=data['directoryName']
        if not name or name in ('.','..') or '/' in name or '\\' in name:return False
        folder=root/name
        manifest=json.loads((folder/'manifest.json').read_text())
        if manifest['expectedPreviousMigrationVersion']!=version or manifest['backupKind']!='automatic_pre_migration' or manifest['files']!=expected or manifest['sourceFiles']!=expected:return False
        return all((folder/i['fileName']).is_file() and digest(folder/i['fileName'])==i['sha256'] and (folder/i['fileName']).stat().st_size==i['sizeBytes'] for i in expected)
    except (OSError,ValueError,TypeError,KeyError):return False

def backup(root,source,version):
    root.mkdir(exist_ok=True)
    marker=root/f'v1_from_schema_{version}_complete';fp=fingerprints(source)
    if valid_marker(marker,root,fp,version):return 'reused'
    folder=root/f'before_{time.time_ns()}'
    folder.mkdir()
    for i in fp:
        dst=folder/i['fileName'];dst.write_bytes((source.parent/i['fileName']).read_bytes())
        assert digest(dst)==i['sha256']
    assert fp==fingerprints(source)
    (folder/'manifest.json').write_text(json.dumps(dict(backupKind='automatic_pre_migration',expectedPreviousMigrationVersion=version,files=fp,sourceFiles=fp)))
    temp=root/'.marker_tmp'
    temp.write_text(json.dumps(dict(format=2,previousSchema=version,sourceFiles=fp,directoryName=folder.name)))
    os.replace(temp,marker)
    return 'created'

with tempfile.TemporaryDirectory() as td:
    root=Path(td);src=root/'rv_harness.db';backups=root/'pre_migration';src.write_bytes(b'A:052')
    assert backup(backups,src,52)=='created'
    assert backup(backups,src,52)=='reused'
    src.write_bytes(b'B:052')
    assert backup(backups,src,52)=='created', 'restored B must get fresh backup'
    saved=list(backups.glob('before_*'))
    assert len(saved)==2
    assert any((folder/src.name).read_bytes()==b'A:052' for folder in saved)
    assert any((folder/src.name).read_bytes()==b'B:052' for folder in saved)
    marker=backups/'v1_from_schema_52_complete'
    current=json.loads(marker.read_text());(backups/current['directoryName']/src.name).unlink()
    assert backup(backups,src,52)=='created','orphan marker must not suppress backup'
    assert len(list(backups.glob('before_*')))==3
    marker.write_text('/a/legacy/marker/path')
    assert backup(backups,src,52)=='created','legacy path marker must not suppress backup'
    # WAL evolution is also tracked, not just the main database file.
    src.with_name(src.name+'-wal').write_bytes(b'new-wal')
    assert backup(backups,src,52)=='created'
    assert backup(backups,src,52)=='reused'
    print('PASS: A->B same-schema restore makes second verified backup; original A retained')
    print('PASS: orphaned/legacy marker, changed WAL, verified reuse, no silent skip')
print('WARNING: reference Python model + static Rust source assertion, not native execution')
