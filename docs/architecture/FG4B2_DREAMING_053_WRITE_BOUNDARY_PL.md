# FG-4B2 | Single Dreaming 053: Start / CAS / checkpoint / fenced settlement (kandydat)

**Status: REVIEW ONLY. Nie instalować.** Pakiet łączy zaakceptowany do niezależnego audytu FG-4B Preparation Fence z kolejnym etapem implementacji V1/V2. Nie stanowi produkcyjnego przełączenia ekranów Start, Dry Run i Resume.

## Zmiany

- `src/storage/sqlite/singleDreaming053Store.ts` to nowy, typowany magazyn jednej pamięci, który używa wyłącznie sześciu wcześniej zdefiniowanych operacji `dreaming_single_*_02`. Wykorzystano pięć: insert, update V1, update V2, settlement V1 oraz settlement V2. Waliduje snapshot kontraktu 2 i hashe dokumentów, weryfikuje zapis po publikacji, a przy claim/checkpoint/pause egzekwuje rewizję i lokalny lease. Zapis settlementu przechodzi przez jeden natywny fixed-write/savepoint i sprawdza dowód rezultatu. Analiza V2 (`dreaming_single_v2_settle_02`) pozostaje dotychczasowym, odrębnym etapem i musi być dopięta do workflow.
- `src/storage/repository.ts` daje opcjonalne `singleDreaming053`, aby nie zmieniać interfejsów legacy 052.
- `src/storage/sqliteRepository.ts` udostępnia magazyn tylko z aktywnym `workflowContext`. Każda mutacja ponownie sprawdza schemat 053 oraz właściciela workflow przez native `workflowOwnershipNative(check)` i przechodzi przez centralny dispatcher. Sam fakt posiadania getteru nie może uruchomić 053 w Browser ani przez stare ekrany.
- `src/dreaming/startSingleDreaming053.ts` to opt-in granica Start dla wcześniej przygotowanego snapshotu V1/V2: uzyskuje profilowy workflow lease, ponawia przygotowanie `readSingleDreamingMemory` pod ownership, odrzuca stare `fieldGuideLanguage`, zmieniony route i dokumenty, a następnie przekazuje kanoniczny snapshot do nowego writera.
- `scripts/verify_fg4b2_*.cjs` uruchamia rzeczywisty przetranspilowany TS z kontrolowanym dispatcherem i testuje sukces V1/V2, CAS, lease, checkpoint, settlement, odmowy i brak wywołań starego writera. To test adapterów, a nie rzeczywistego Tauri.

## Granice bezpieczeństwa

1. `startSingleDreaming053()` nie jest podłączony do rzeczywistych ekranów ani wyboru źródeł. Przed przełączeniem trzeba użyć istniejącego, pełnego provider/sources/budget preflight, nie budować dowolnego JSON-u w UI.
2. Bramka JavaScript nie zastępuje walidacji pod blokadą w natywnym dispatcherze. Odbiór wymaga wykazania, że *każda* operacja 053, w tym progress i V2 settlement, sprawdza rzeczywistego właściciela i epokę oraz stale base w atomowej transakcji. Aktualny kandydat natywny nie był kompilowany.
3. Współbieżność pomiędzy procesami / oknami, a także rzeczywisty Browser fenced settlement, nadal wymagają osobnych testów i integracji. Nie można przedwcześnie odblokować legacy Dreaming na 053.
4. `settleMemory()` nie tworzy wersji poza stałą transakcją: w przypadku `updated` opiera się na triggerach 053 i weryfikacji natywnej istniejącego `dreaming_single_write.rs`. Nie wolno zastąpić tego publicznym `createFieldGuideVersion(activationSource='dreaming')`.
5. V2 hypothesis analysis, historyczny Resume i promocje, backup/restore/purge i Research Lock nie są tu zamknięte. Inicjalizacja 053 i pełna kompilacja Rust/Tauri pozostają osobnymi bramkami.
6. Kod należy scalić z **potwierdzonym aktualnym HEAD**. Historyczna baza i overlay nie zastępują CI/Windows.

## Odbiór etapu

- `tsc --noEmit`: wymagany PASS na odtworzonej aplikacji.
- Testy `node scripts/verify_fg4b2_single_dreaming_store.cjs` oraz `node scripts/verify_fg4b2_start_boundary.cjs`: PASS.
- Pełna reprodukcja FG-4A i wcześniejsze testy FG-4B preparation fence muszą pozostać zielone.
- Przed instalacyjnym CHANGED_FILES niezbędny rzeczywisty native SQLx/Tauri, źródła/preflight V1 i V2, provider dispatch, V2 analysis/checkpoints, pełny fenced settlement z Viewer Notes, Resume oraz UI/CI.

**Wniosek:** przekazać razem z FG-4B Preparation Fence do jednego niezależnego audytu. Nie oznaczać całego FG-4 ani całej migracji jako gotowych do instalacji.
