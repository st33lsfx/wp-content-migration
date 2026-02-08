import { NextResponse } from "next/server";
import puppeteer, { Browser } from "puppeteer-core";
import chromium from "@sparticuz/chromium";

interface CrawledLink {
  url: string;
  title: string;
  depth: number;
  foundOn: string;
}

// Crawl entire site recursively
export async function POST(req: Request) {
  let browser: Browser | null = null;

  try {
    const { url, maxPages = 100, maxDepth = 3 } = await req.json();

    if (!url) {
      return NextResponse.json({ error: "URL is required", links: [] }, { status: 400 });
    }

    let baseUrl: URL;
    try {
      baseUrl = new URL(url);
    } catch {
      return NextResponse.json({ error: "Invalid URL format", links: [] }, { status: 400 });
    }

    const origin = baseUrl.origin;

    const visited = new Set<string>();
    const toVisit: Array<{ url: string; depth: number; foundOn: string }> = [
      { url: origin, depth: 0, foundOn: origin }
    ];
    const allLinks: CrawledLink[] = [];

    try {
      const isVercel =
        process.env.VERCEL === "1" || process.env.AWS_LAMBDA_FUNCTION_VERSION;

      console.log(`[Crawl] Starting crawl for: ${url}, isVercel: ${isVercel}`);

      if (isVercel) {
        const execPath = await chromium.executablePath();
        console.log(`[Crawl] Chromium path: ${execPath}`);
        browser = await puppeteer.launch({
          args: [
            ...chromium.args,
            "--no-sandbox",
            "--disable-setuid-sandbox",
            "--disable-dev-shm-usage",
            "--disable-gpu",
            "--single-process",
          ],
          defaultViewport: { width: 1920, height: 1080 },
          executablePath: execPath,
          headless: chromium.headless,
        });
      } else {
        browser = await puppeteer.launch({
          headless: true,
          executablePath:
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
          args: ["--no-sandbox", "--disable-setuid-sandbox"],
          defaultViewport: { width: 1920, height: 1080 },
        });
      }

      console.log(`[Crawl] Browser launched successfully`);

      const page = await browser.newPage();
      await page.setUserAgent(
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
      );

      // BFS crawl
      while (toVisit.length > 0 && allLinks.length < maxPages) {
        const current = toVisit.shift()!;
        const normalizedUrl = current.url.replace(/\/$/, "");

        if (visited.has(normalizedUrl)) continue;
        if (current.depth > maxDepth) continue;

        visited.add(normalizedUrl);

        try {
          await page.goto(current.url, {
            waitUntil: "domcontentloaded",
            timeout: 15000
          });

          // Get page title and all links
          const pageData = await page.evaluate((originUrl) => {
            const title = document.title || "";
            const links: Array<{ href: string; text: string }> = [];

            document.querySelectorAll("a").forEach((a) => {
              const href = a.href;
              const text = a.textContent?.trim() || a.title || "";

              if (
                href &&
                href.startsWith(originUrl) &&
                !href.includes("#") &&
                !href.startsWith("javascript:") &&
                !href.includes("/wp-admin") &&
                !href.includes("/wp-login") &&
                !href.includes("/wp-content/uploads/") &&
                !href.match(/\.(jpg|jpeg|png|gif|pdf|zip|css|js)$/i)
              ) {
                links.push({ href, text });
              }
            });

            return { title, links };
          }, origin);

          // Add this page to results
          allLinks.push({
            url: current.url,
            title: pageData.title,
            depth: current.depth,
            foundOn: current.foundOn,
          });

          // Add new links to visit queue
          for (const link of pageData.links) {
            const normalized = link.href.replace(/\/$/, "");
            if (!visited.has(normalized) && allLinks.length + toVisit.length < maxPages) {
              // Check if not already in queue
              if (!toVisit.some(t => t.url.replace(/\/$/, "") === normalized)) {
                toVisit.push({
                  url: link.href,
                  depth: current.depth + 1,
                  foundOn: current.url,
                });
              }
            }
          }
        } catch (pageError) {
          console.error(`Error crawling ${current.url}:`, pageError);
          // Continue with other pages
        }
      }
    } catch (browserError) {
      console.error("Browser error:", browserError);
      throw browserError;
    }

    // Sort by depth, then alphabetically
    allLinks.sort((a, b) => {
      if (a.depth !== b.depth) return a.depth - b.depth;
      return a.url.localeCompare(b.url);
    });

    return NextResponse.json({
      links: allLinks,
      count: allLinks.length,
      baseUrl: origin,
      crawledPages: visited.size,
    });
  } catch (error) {
    console.error("Site crawl error:", error);
    return NextResponse.json(
      {
        error: error instanceof Error ? error.message : "Internal Server Error",
        links: [], // Always return links array for frontend compatibility
      },
      { status: 500 }
    );
  } finally {
    if (browser) {
      try {
        await browser.close();
      } catch (e) {
        console.error("Error closing browser:", e);
      }
    }
  }
}
