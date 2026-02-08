# WP Content Migration Professional

🚀 **Profesionální nástroj pro automatickou migraci obsahu z legacy webů do WordPress s ACF bloky**

> _"Stále častěji se dostáváme do situace, kdy klient má potřebu nového webu, ale bariérou je rozsáhlý obsah. Tento nástroj překonává tyto bariéry strukturovaným scrapingem a spolehlivou implementací."_

## Přehled

Tento projekt řeší problém migrace obsahu ("Content First") profesionálním způsobem. Skládá se ze dvou částí:

1. **Next.js Dashboard** (Scraper Engine) - Inteligentní extrakce obsahu, DOM tree walking, vizuální detekce bloků.
2. **WordPress Plugin** (Import Adapter) - Bezpečný import do ACF bloků nebo nativních Postů s podporou médií.

## Architektura

```
┌─────────────────────────────────────────────────────────────────┐
│                    NEXT.JS APP (Vercel)                         │
│  ┌──────────────┐    ┌──────────────┐    ┌─────────────────┐   │
│  │   Scraper    │ -> │  Dashboard   │ -> │  Batch Engine   │   │
│  │   Puppeteer  │    │  (UI)        │    │  & Link Scan    │   │
│  └──────────────┘    └──────────────┘    └─────────────────┘   │
└─────────────────────────────────────────────────────────────────┘
                              ↓ REST API (Base64 Secured)
┌─────────────────────────────────────────────────────────────────┐
│                    WORDPRESS PLUGIN                             │
│  ┌──────────────────┐    ┌─────────────────────────────────┐   │
│  │  Import Handler  │ -> │  ACF Block / Post Generation    │   │
│  └──────────────────┘    └─────────────────────────────────┘   │
└─────────────────────────────────────────────────────────────────┘
```

## Klíčové Funkce

### 🕷️ Profesionální Scraper (Next.js)

- **Inteligentní Crawling**: Puppeteer-based scraping s podporou SPA a Lazy Loading (auto-scroll).
- **DOM Tree Walking**: Pokročilá analýza struktury webu, ne jen "regex".
- **Vizuální Detekce**: Rozpoznávání sekcí (Hero, Cards, Video, Form) na základě CSS/HTML vzorů.
- **Link Scanner**: Automatické nalezení všech článků na blogu pro hromadný import.
- **Odolnost**: Ošetření chyb, timeoutů a dynamického obsahu.

### 🔌 WordPress Integrační Plugin

- **Base64 Data Transfer**: Zajišťuje 100% integritu dat (řeší problémy s neescapovanými znaky a JSON syntaxí).
- **Hromadný Import**: Podpora pro import stovek článků najednou (`post_type: post`).
- **Media Sideloading**: Automatické stažení `og:image` jako Featured Image.
- **ACF "Magic Wand"**: Asistent přímo v editoru pro doplňování dat do políček.
- **Gutenberg Native**: Generuje validní blokovou strukturu (`<!-- wp:act/block ... -->`).

## Instalace

### 1. Deploy na Vercel

```bash
# Clone repo
git clone https://github.com/your-repo/wp-content-migration.git
cd wp-content-migration

# Install dependencies
npm install

# Development
npm run dev

# Deploy to Vercel
vercel
```

### 2. Instalace WP Pluginu

1. Zkopírujte složku `wp-plugin` do `wp-content/plugins/`
2. Přejmenujte na `wp-content-migration`
3. Aktivujte plugin v administraci
4. Nastavte URL Vercel aplikace v **Content Migration → Nastavení**

## Použití

### Krok 1: Scraping

1. Otevřete Vercel aplikaci
2. Zadejte URL starého webu
3. Klikněte na **Scrape**
4. Zkontrolujte detekované sekce

### Krok 2: Mapování

Každá sekce je automaticky mapována na ACF blok podle typu:

| Typ sekce       | ACF Block          |
| --------------- | ------------------ |
| Hero            | `acf/hero-section` |
| Text            | `acf/text-block`   |
| Text s obrázkem | `acf/text-image`   |
| Karty/Služby    | `acf/cards-grid`   |
| CTA             | `acf/cta-section`  |
| Reference       | `acf/testimonials` |
| FAQ             | `acf/faq`          |
| Galerie         | `acf/gallery`      |

### Krok 3: Export & Import

1. Klikněte na **Generovat JSON**
2. Zkopírujte JSON
3. V WordPress přejděte na **Content Migration**
4. Vložte JSON a klikněte na **Spustit import**

## Konfigurace

### Vlastní ACF bloky

Pokud máte vlastní ACF bloky s jiným pojmenováním, můžete upravit mapování v:

```typescript
// src/lib/acf-mapper.ts
export const defaultBlockMappings = {
  hero: {
    blockName: "acf/vas-hero-block", // <- změňte zde
    fieldMap: {
      title: "vas_field_name", // <- a zde
    },
  },
  // ...
};
```

### Vercel Limity

- **Execution time**: max 60s (Pro plan), 10s (Hobby)
- **Bundle size**: ~250MB (Chromium)
- Pro velké weby použijte queue systém

## Vývoj

```bash
# Install dependencies
npm install

# Development server
npm run dev

# Build
npm run build

# Lint
npm run lint
```

## Struktura projektu

```
├── src/
│   ├── app/
│   │   ├── api/
│   │   │   ├── scrape/route.ts    # Scraping endpoint
│   │   │   └── export/route.ts    # ACF export endpoint
│   │   ├── page.tsx               # Dashboard UI
│   │   └── layout.tsx
│   └── lib/
│       ├── scraper.ts             # Puppeteer logic
│       └── acf-mapper.ts          # ACF mapping
├── wp-plugin/
│   ├── wp-content-migration.php   # Main plugin file
│   └── assets/
│       ├── admin.css
│       └── admin.js
└── README.md
```

## Roadmap

- [ ] Drag & drop mapování sekcí
- [ ] Batch processing pro velké weby
- [ ] Přímé propojení s WP REST API
- [ ] AI-powered detekce sekcí
- [ ] Historie migrací
- [ ] Podpora více jazyků (WPML)

## License

MIT

## Autoři

Vaše společnost - [https://yourcompany.cz](https://yourcompany.cz)
