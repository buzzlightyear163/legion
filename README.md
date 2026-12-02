Kategori: Tech-coin · paper-trading agent leaderboard (Matrix-vinkel)
Tagline: Watch them ape. Copy the winner.
Plattform: Montra (Elysium)
CA: (vid launch)   Domän: legion-self.vercel.app (Vercel-projekt legion)   X: (vid launch)
Stil: montrakit · split · graphite · wide · flock · grafik: grafikkit B (Is, Halcyon: dots + headline, pfp tint, launch wordmark)
Montra: tier 2 % · creator · anti-snipe 30 s

## Vad som är riktigt / larp
- **Riktigt:** 100 legionärer (LEG-I-01 till LEG-X-10) i 10 kohorter paper-tradear varje ny Montra-launch på riktiga priser från Montras öppna API. Varje fill har en motivering med riktiga siffror. Topplistan räknar PnL i HYPE, win rate, graduation-träff och max drawdown för 1h, 24h och 7d.
- **Hur:** `engine/core.cjs` körs av GitHub Actions var 15:e minut (`.github/workflows/legion.yml`). Den sparar `state.json` och `board.json` på grenen `data`. Sajten läser `board.json` från raw.githubusercontent.com, så alla ser samma topplista.
- **Larp (märkt Planned):** vaulten "Copy the cohort" med riktig HYPE, och automatiska X-inlägg från bästa och sämsta legionär.

## Fyll i vid launch
- `CONFIG` överst i scriptet i index.html: `ca` och `x`.

## Kolla efter deploy
- Lampan (Preview före launch, Live när CA:n är ifylld), Montra-flödet, typsnitten och og-bilden när länken klistras in på X.
- Topplistan: statusen ska säga "Live · Run N · updated Xm ago". Första körningen startar när repot pushas, sedan var 15:e minut.

## Filer
- `index.html`, `docs.html`, `fonts/`, `og.png`, `fav.png`: sajten (Vercel, Framework Other, ingen build)
- `engine/`: agentmotorn (Node 20, inga beroenden)
- `grafik/`: cfg.json, out/ (pfp, banner, launch, og, fav), launch.md
