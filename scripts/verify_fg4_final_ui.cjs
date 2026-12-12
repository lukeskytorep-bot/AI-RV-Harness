const assert=require('node:assert/strict');const fs=require('node:fs');const path=require('node:path');const ts=require(process.env.TYPESCRIPT_MODULE||'/opt/nvm/versions/node/v22.16.0/lib/node_modules/typescript');
const root=path.resolve(__dirname,'..');
for(const rel of ['src/features/aiCenter/SingleDreaming053Panel.tsx','src/features/aiCenter/DreamingPanel.tsx','src/dreaming/prepareSingleDreaming053.ts','src/dreaming/startSingleDreaming053.ts','src/dreaming/executeSingleDreaming053.ts','src/dreaming/singleDreaming053Compatibility.ts','src/storage/sqlite/singleDreaming053Store.ts']){
 const file=path.join(root,rel),source=fs.readFileSync(file,'utf8');const result=ts.transpileModule(source,{fileName:file,compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.ReactJSX},reportDiagnostics:true});
 const errors=(result.diagnostics||[]).filter(d=>d.category===ts.DiagnosticCategory.Error);assert.equal(errors.length,0,rel+': '+errors.map(d=>ts.flattenDiagnosticMessageText(d.messageText,'\n')).join('; '));
}
const panel=fs.readFileSync(path.join(root,'src/features/aiCenter/SingleDreaming053Panel.tsx'),'utf8');
for(const token of ['prepareSingleDreaming053','startSingleDreaming053','executeSingleDreaming053','Dry Run','Start','STOP','Resume','listLegacyDreaming053'])assert.ok(panel.includes(token),'missing '+token);
assert.ok(panel.includes('const fresh=await preparation()'),'Start must repeat preflight');
const gate=fs.readFileSync(path.join(root,'src/features/aiCenter/DreamingPanel.tsx'),'utf8');assert.ok(/contract === 2[^]*SingleDreaming053Panel/.test(gate));assert.ok(gate.includes('sessionLanguage={props.sessionLanguage}'));assert.ok(gate.includes('timeoutMs={props.timeoutMs}'));
console.log('FG4 final UI PASS: contract-2 panel transpiles; fresh preflight, Start/STOP/Resume, 053 and legacy read-only history wired');
