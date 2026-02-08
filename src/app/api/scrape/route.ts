import { NextRequest, NextResponse } from "next/server";
import { scrapePage, ScrapedPage } from "@/lib/scraper";

export const maxDuration = 60; // Max execution time (Pro plan)

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const { url, urls, paths } = body;

    // Podpora pro více URL (nový formát)
    if (urls && Array.isArray(urls) && urls.length > 0) {
      const validUrls = urls.filter((u: string) => {
        try {
          new URL(u);
          return true;
        } catch {
          return false;
        }
      });

      if (validUrls.length === 0) {
        return NextResponse.json(
          { error: "Žádná platná URL nebyla zadána" },
          { status: 400 },
        );
      }

      // Scrape všechny URL paralelně (max 3 současně pro memory limit)
      const pages: ScrapedPage[] = [];
      const errors: Array<{ url: string; error: string }> = [];
      const batchSize = 3;

      for (let i = 0; i < validUrls.length; i += batchSize) {
        const batch = validUrls.slice(i, i + batchSize);
        const results = await Promise.allSettled(
          batch.map((pageUrl: string) => scrapePage(pageUrl)),
        );

        results.forEach((result, index) => {
          if (result.status === "fulfilled") {
            pages.push(result.value);
          } else {
            errors.push({
              url: batch[index],
              error: result.reason?.message || "Neznámá chyba",
            });
          }
        });
      }

      return NextResponse.json({
        success: true,
        data: {
          sourceUrl: validUrls[0],
          scrapedAt: new Date().toISOString(),
          pages,
          errors: errors.length > 0 ? errors : undefined,
        },
      });
    }

    // Zpětná kompatibilita - jeden URL
    if (!url) {
      return NextResponse.json({ error: "URL je povinná" }, { status: 400 });
    }

    // Validace URL
    try {
      new URL(url);
    } catch {
      return NextResponse.json({ error: "Neplatná URL" }, { status: 400 });
    }

    // Pokud jsou zadané paths, scrapuj více stránek
    if (paths && Array.isArray(paths) && paths.length > 0) {
      const pages: ScrapedPage[] = [];
      const errors: Array<{ url: string; error: string }> = [];

      for (const path of paths) {
        const fullUrl = new URL(path, url).toString();
        try {
          const page = await scrapePage(fullUrl);
          pages.push(page);
        } catch (error) {
          errors.push({
            url: fullUrl,
            error: error instanceof Error ? error.message : "Neznámá chyba",
          });
        }
      }

      return NextResponse.json({
        success: true,
        data: {
          sourceUrl: url,
          scrapedAt: new Date().toISOString(),
          pages,
          errors: errors.length > 0 ? errors : undefined,
        },
      });
    }

    // Jinak scrapuj jen jednu stránku
    console.log(`[API] Scraping single URL: ${url}`);
    const page = await scrapePage(url);
    console.log(
      `[API] Scrape complete. Found ${page.sections.length} sections`,
    );

    return NextResponse.json({
      success: true,
      data: {
        sourceUrl: url,
        scrapedAt: new Date().toISOString(),
        pages: [page],
      },
    });
  } catch (error) {
    console.error("Scrape error:", error);

    // Better error messages
    let errorMessage = "Chyba při scrapování";
    let details = error instanceof Error ? error.message : "Neznámá chyba";

    if (details.includes("net::ERR_NAME_NOT_RESOLVED")) {
      errorMessage = "Stránka nebyla nalezena";
      details = "Zkontrolujte, zda je URL správně zadaná a web existuje.";
    } else if (details.includes("Timeout")) {
      errorMessage = "Časový limit vypršel";
      details =
        "Stránka se nenačetla včas. Zkuste to znovu nebo zvolte jinou stránku.";
    } else if (details.includes("net::ERR_CONNECTION_REFUSED")) {
      errorMessage = "Připojení odmítnuto";
      details = "Server odmítl připojení. Web může být nedostupný.";
    }

    return NextResponse.json(
      {
        error: errorMessage,
        details,
      },
      { status: 500 },
    );
  }
}

export async function GET() {
  return NextResponse.json({
    message: "WP Content Migration Scraper API",
    version: "1.0",
    usage: {
      method: "POST",
      body: {
        urls: ["https://example.com", "https://example.com/about"], // new format
        url: "https://example.com", // legacy
        paths: ["/", "/about", "/services"], // optional with url
      },
    },
  });
}
