import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { sqliteThinkingHistory } from "./sqlite/thinkingHistory";
import { operationForWriteQuery } from "./databaseWriteOperations";
import { clearDisplayThinking, displayThinking, rememberThinking } from "../providers/displayThinking";
import { refreshThinkingIndex, connectThinkingHistory, hasSavedThinking, loadThinking, failedThinking } from "../providers/thinkingHistory";
import { SqliteSettingsModelsRepository } from "./sqlite/settingsModelsRepository";
import { createDefaultSettings } from "../startupDefaults";

it("reopens opted-in display data separately from chat and purges orphan blocks",async()=>{
  const dir=mkdtempSync(join(tmpdir(),"think2-"));
  const file=join(dir,"test.db");
  let db=new DatabaseSync(file);
  const bind=(values:unknown[]=[])=>Object.fromEntries(values.map((v,i)=>["$"+(i+1),v as SQLInputValue]));
  const select=async<T>(q:string,v?:unknown[])=>db.prepare(q).all(bind(v)) as T;
  function write(q:string,v?:unknown[]) {
    operationForWriteQuery(q);
    return Number(db.prepare(q).run(bind(v)).changes);
  }
  const repo=()=>sqliteThinkingHistory(select,async(q,v)=>({rowsAffected:write(q,v)}));
  const settings=new SqliteSettingsModelsRepository({select,
    executeTransaction:async statements=>statements.map(s=>write(s.query,s.values)),
    executeWrite:async(q,v)=>({rowsAffected:write(q,v)})});
  const response={content:"answer",reasoningContent:"test 🟢\nprivate"};
  try {
    const root=new URL("../../src-tauri/migrations/",import.meta.url);
    for(const name of readdirSync(root).filter(n=>n.endsWith(".sql")).sort())
      db.exec("BEGIN;"+readFileSync(new URL(name,root),"utf8")+"\nCOMMIT;");
    for (const [id,provider] of [["custom","custom_openai"],["router","openrouter"],["second","openrouter"]]) {
      await settings.createProviderConfig({id,provider:provider as "custom_openai"|"openrouter",label:id,credentialId:id,baseUrl:provider==="custom_openai"?"https://example.org/v1":undefined});
    }
    expect(await repo().retention!("custom")).toBe(true);
    db.exec("INSERT INTO app_settings VALUES('retainThinking','false','now')");
    expect(await repo().retention!("custom")).toBe(false);
    expect(await repo().retention!("router")).toBe(true);
    await repo().setRetention!("second",false);
    expect(await repo().retention!("second")).toBe(false);
    expect(await repo().retention!("router")).toBe(true);
    await connectThinkingHistory(repo());
    await rememberThinking("chat:a","custom_openai",response,"thread","custom");
    expect(displayThinking("chat:a")).toBe(response.reasoningContent);
    expect(await repo().list()).toEqual([]);
    await settings.createProviderConfig({id:"new",provider:"custom_openai",label:"New",baseUrl:"https://example.org/v1",credentialId:"new",keepThinking:true});
    expect(await repo().retention!("new")).toBe(true);
    await settings.updateProviderCustomWireSettings("custom",{stableViewerIdentity:false,rvActivityHeaders:false,customStreamingEnabled:true,customCompatibilityProfile:"generic",keepThinking:true});
    expect(await repo().retention!("custom")).toBe(true);

    for(const id of ["chat:b","post:s:0","rv:attempt","tel:call"])
      await rememberThinking(id,"custom_openai",response,"thread","custom");
    await rememberThinking("chat:or","openrouter",response,"deleted","router");
    await rememberThinking("chat:off","openrouter",response,"thread","second");
    expect(await repo().read("chat:or")).toBe(response.reasoningContent);
    expect(await repo().read("chat:off")).toBeUndefined();
    clearDisplayThinking();
    db.close();
    db=new DatabaseSync(file);
    await connectThinkingHistory(repo());
    expect(await repo().retention!("custom")).toBe(true);
    expect(await repo().list()).toHaveLength(5);
    expect(displayThinking("chat:b")).toBeUndefined();
    expect(hasSavedThinking("chat:a")).toBe(false);
    expect(await loadThinking("chat:b")).toBe(response.reasoningContent);
    const local=repo();
    await connectThinkingHistory(local);

    const remote=new DatabaseSync(file);
    try {
      remote.prepare("UPDATE app_settings SET value='false' WHERE key='provider.keepThinking.custom'").run();
      await settings.saveSettings({...createDefaultSettings(),retainThinking:true});
      expect(await local.retention!("custom")).toBe(false);
      await rememberThinking("chat:blocked","custom_openai",response,"thread","custom");
      expect(await local.read("chat:blocked")).toBeUndefined();
      expect(hasSavedThinking("chat:blocked")).toBe(false);
      expect(displayThinking("chat:blocked")).toBe(response.reasoningContent);
      remote.exec("UPDATE app_settings SET value='true' WHERE key='provider.keepThinking.custom'");
      const other=sqliteThinkingHistory(select,async(q,v)=>({rowsAffected:Number(remote.prepare(q).run(bind(v)).changes)}));
      expect(await other.save("chat:other","deleted","second","custom")).toBe(true);
      expect(hasSavedThinking("chat:other")).toBe(false);
      await refreshThinkingIndex(local);
      expect(await loadThinking("chat:other")).toBe("second");
      remote.exec("DELETE FROM app_settings WHERE key='rvh.think.v1:chat:other'");
      await refreshThinkingIndex(local);
      expect(hasSavedThinking("chat:other")).toBe(false);
    } finally {remote.close();}
    await local.setRetention!("custom",false);

    await rememberThinking("chat:c","custom_openai",response,"thread","custom");
    expect(await repo().read("chat:c")).toBeUndefined();
    expect(await repo().read("chat:b")).toBe(response.reasoningContent);
    expect(await repo().retention!("custom")).toBeFalsy();
    const rust=readFileSync(new URL("../../src-tauri/src/database.rs",import.meta.url),"utf8");
    const cleanup=rust.match(/r#"(DELETE FROM app_settings WHERE key GLOB 'rvh\.think\.v1:\*'[\s\S]*?)"#/)![1];
    db.exec("INSERT INTO profiles(id,display_name,created_at,updated_at) VALUES('p','P','t','t'); INSERT INTO workspaces(id,profile_id,name,created_at,updated_at,last_opened_at,kind) VALUES('w','p','W','t','t','t','conversation'); INSERT INTO chat_threads(id,workspace_id,mode,title,created_at,updated_at) VALUES('thread','w','conversation','T','t','t');");
    db.exec(cleanup);
    expect(await repo().list()).toEqual(["chat:b"]);
    await local.setRetention!("custom",true);
    await repo().save("chat:b","removed",response.reasoningContent,"custom");
    db.exec(cleanup);
    expect(await repo().list()).toEqual([]);

    db.exec("PRAGMA query_only=ON");
    await rememberThinking("chat:fail","custom_openai",response,"thread","custom");
    expect(failedThinking("chat:fail")).toBe(true);
    expect(displayThinking("chat:fail")).toBe(response.reasoningContent);
  } finally {
    await connectThinkingHistory();
    clearDisplayThinking();
    db.close();
    rmSync(dir,{recursive:true,force:true});
  }
}, 60_000);
