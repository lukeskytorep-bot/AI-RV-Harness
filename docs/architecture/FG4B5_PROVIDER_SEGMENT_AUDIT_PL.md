# FG-4B5: STOP, pre-claim i granica providera Dreaming 053

Status: **REVIEW ONLY, NIE INSTALOWAĆ**.

## Zmiany

- P2-09: jeżeli STOP nastąpi w czasie końcowego natywnego `renew()` albo cleanup `pause()`, wynik segmentu nie może być sukcesem. Nie wycofujemy wcześniej zatwierdzonego settlementu. W czasie cleanup driver czeka na kolejkę CAS i zwalnia *wyłącznie* swój lease.
- P3-02: interwał heartbeat jest walidowany **przed claim**. Gdy po claim zawiedzie inicjalizacja lub praca, granica Resume próbuje zwolnić tylko bieżący owner/epoch/revision, nie cudzy lease.
- `settleMemory` status `conflict` lub nieznany zamyka kolejkę operacji, wyklucza kolejne checkpointy. Brak automatycznego retry po niejednoznacznym wyniku.
- Nowy `executeSingleDreaming053ProviderSegment` wiąże działający executor providera `executeProviderChat` z `resumeSingleDreaming053`, zamrożonymi wiadomościami i parametrami, modelem z trasy Viewera, walidacją wyniku protokołu, trwałym checkpointem oraz zamkniętym rozliczeniem pamięci. Dla V2 wymaga jawnego potwierdzenia poprawnej analizy hipotez. Testy są oparte na realnym skompilowanym/transpilowanym kodzie TypeScript i deterministycznym transporcie próbnym.

## Granice włączenia do produkcji

**Nie włączono starego DreamingPanel na 053**: renderowanie historii, start przygotowania, źródła, limity budżetów, V2 hypothesis analysis i Resume są splecione ze schematem legacy, a ich podmiana bez testów grozi niekompatybilnością. Nowy provider segment stanowi jawne wejście dla przyszłego kontrolera UI, nie jest dowodem działającego interfejsu. Callback `validate` musi wykorzystać pełne, aktualne walidatory V1/V2 i zweryfikować finalną treść oraz dowody; sam booleowski znacznik V2 nie jest wystarczającym samodzielnym dowodem.

`executeProviderChat` korzysta z istniejącego kodu providera. Test wykorzystuje jednoznaczną atrapę transportu, nie rzeczywisty OpenRouter/Google ani native Tauri. Nie sprawdzono end-to-end `updated`, retry po awarii procesu, SQLx/cross-process, pełnego CI ani Windows. Bez właścicielskiego fenced settlementu po stronie SQLite nie należy produkcyjnie aktywować tego segmentu.

## Odbiór

1. `node scripts/verify_fg4b5_stop_preclaim_conflict.cjs` dla V1/V2 (STOP during final renew, STOP during cleanup, invalid heartbeat prior claim, conflict).
2. `node scripts/verify_fg4b5_provider_segment.cjs` dla V1/V2 (dostępny executor, checkpoint przed settlement, weryfikacja trasy, konflikt i walidacja V2).
3. Dotychczasowe osiem skryptów FG-4A/B/B2/B3/B4. Pożądaną bramką finalną są kompilacja Rust, prawdziwa baza 053, UI, provider i STOP/Resume z dwoma procesami.

Nie modyfikowano faz SQL migracji 053, selektora FG-1, Viewer Notes ani natywnych triggerów.
