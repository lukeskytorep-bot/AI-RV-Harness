# FG-4 FINAL AUDIT FIX 1 — P1-01, P2-10, P2-11

Status: REVIEW ONLY. Ten dokument opisuje korektę integracyjną kandydata FG-4 po niezależnym audycie. Nie zmienia selektora FG-1, siedmiu faz migracji 053 ani trwałego schematu SQLite.

## P1-01 — pełna trasa providera

`startSingleDreaming053` nie zastępuje już przygotowanej trasy minimalnym bindingiem pamięci. Pod właścicielską blokadą odczytywane i weryfikowane są: provider, providerConfigId, credentialId, credentialFingerprint, normalizedBaseUrl, modelId, capabilities, streamingMode i customOutputTokenField. Pełny binding jest odczytywany ponownie po asynchronicznym dowodzie pamięci, a snapshot jest zapisywany dopiero po potwierdzeniu identyczności.

Weryfikacja pozostaje wielowarstwowa: Start zamraża trasę, istniejący `attemptExecution` ponownie sprawdza aktualny profil, konfigurację, poświadczenie, transport i możliwości modelu przed dispatch, a natywny writer nadal kontroluje binding tożsamości w transakcji.

## P2-10 — odzyskanie wygasłego `running`

Warstwa kompatybilności V1/V2 dopuszcza nową epokę właściciela także wtedy, gdy poprzedni trwały stan to `running`. O tym, czy lease rzeczywiście wygasł i czy przejęcie wygrywa wyścig CAS, rozstrzyga `SqliteSingleDreaming053Store.claim` oraz natywne zabezpieczenia SQLite. Żywy lease pozostaje nieprzejmowalny.

Interfejs 053 traktuje `paused` oraz `running` z wygasłym `expiresAt` jako odzyskiwalne. Resume jest blokowane przy `memoryConflict` i `preflightRefusal`; Cancel jest dostępny dla odzyskiwalnego przebiegu. Cancel ponownie odczytuje rekord pod workflow ownership przed zapisem.

## P2-11 — dwa SHA snapshotu

Warstwa kompatybilności potrzebuje SHA projekcji in-memory, ponieważ dojrzały silnik V1/V2 waliduje zmodyfikowany widok 052. Trwały kontrakt 053 ma jednak własny, kanoniczny `dreaming_runs.snapshot_sha256`, używany w provenance publikowanych dokumentów.

`DreamingRun.persistedSnapshotSha256` przechowuje wyłącznie zweryfikowany trwały SHA 053. `snapshotSha256` pozostaje hashem projekcji kompatybilności. `exactSettledGuide` przy weryfikacji provenance korzysta z trwałego SHA, bez przepisywania źródłowej wersji Field Guide i bez wyłączania kontroli integralności. Historyczny kontrakt bez tego pola zachowuje dotychczasowe zachowanie przez fallback do `snapshotSha256`.

## Testy korekty

- pełna trasa V1/V2 zostaje zapisana i jest akceptowana przez rzeczywistą kontrolę `attemptExecution`; zmiany credential, capabilities, transportu i custom output field są odrzucane;
- wygasły `running` V1/V2 może zostać przejęty z nową epoką, aktywny lease i stale epoch/CAS są odrzucane, UI oferuje Resume/Cancel dla odzyskiwalnego rekordu;
- raw SHA 053 w provenance po UPDATE Field Guide jest akceptowany także po ponownym odtworzeniu projekcji (Resume); projected SHA i status conflict są odrzucane; no_change zachowuje zamrożoną bazę;
- pełny zestaw `scripts/verify_fg4*.cjs`: 18/18 PASS;
- transpilacja składniowa 879 plików TS/TSX: 0 diagnostyk.

## Bramki nadal wymagające środowiska produkcyjnego

Pełny `tsc -b` nie został ukończony w środowisku roboczym z powodu brakujących lokalnych typów `vite/client` i `node`. Nie wykonano Cargo/Rust, SQLx/Tauri, Windows CI, rzeczywistego kill/restart dwóch procesów ani dispatchu do płatnego providera. Te bramki należą do końcowego odbioru natywnego i FG-6; kandydat pozostaje REVIEW ONLY.
