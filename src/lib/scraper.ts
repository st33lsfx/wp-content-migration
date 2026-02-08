import puppeteer, { Browser, Page } from "puppeteer-core";
import chromium from "@sparticuz/chromium";

// Types pro scraped data
export interface ScrapedSection {
  id: string;
  type:
    | "hero"
    | "text"
    | "text_with_image"
    | "cards"
    | "cta"
    | "testimonials"
    | "faq"
    | "gallery"
    | "header"
    | "footer"
    | "navigation"
    | "form"
    | "video"
    | "unknown";
  order: number;
  selector: string;
  tagName: string;
  boundingBox: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
  content: {
    title?: string;
    subtitle?: string;
    text?: string;
    html?: string;
    image?: string;
    images?: string[];
    backgroundImage?: string;
    links?: { text: string; href: string; isButton?: boolean }[];
    items?: Array<{
      title?: string;
      text?: string;
      image?: string;
    }>;
    video?: string;
    form?: {
      action?: string;
      method?: string;
      fields?: Array<{ name: string; type: string; placeholder?: string }>;
    };
  };
  styles: {
    backgroundColor?: string;
    backgroundImage?: string;
    color?: string;
    fontSize?: string;
    textAlign?: string;
  };
  children: number;
  depth: number;
}

// Article content structure for blog posts
export interface ArticleContent {
  html: string; // Full HTML content of the article
  text: string; // Plain text version
  images: Array<{
    src: string;
    alt?: string;
    width?: number;
    height?: number;
  }>;
  author?: string;
  publishDate?: string;
  categories?: string[];
  tags?: string[];
}

export interface ScrapedPage {
  url: string;
  slug: string;
  title: string;
  metaDescription?: string;
  favicon?: string;
  ogImage?: string;
  sections: ScrapedSection[];
  totalHeight: number;
  viewport: { width: number; height: number };
  // New: Article-specific content for blog posts
  pageType: "article" | "landing" | "unknown";
  articleContent?: ArticleContent;
}

export interface ScrapeResult {
  sourceUrl: string;
  scrapedAt: string;
  pages: ScrapedPage[];
}

// Auto-scroll pro trigger lazy loading a animací
async function autoScroll(page: Page): Promise<number> {
  return await page.evaluate(async () => {
    return await new Promise<number>((resolve) => {
      let totalHeight = 0;
      const distance = 500; // Větší skoky pro rychlejší scroll
      const delay = 50; // Rychlejší

      const timer = setInterval(() => {
        const scrollHeight = document.body.scrollHeight;
        window.scrollBy(0, distance);
        totalHeight += distance;

        // Max 6000px pro Vercel (kvůli timeout limitu)
        if (totalHeight >= scrollHeight || totalHeight > 6000) {
          clearInterval(timer);
          resolve(scrollHeight);
        }
      }, delay);
    });
  });
}

// Hlavní scraping funkce - PROFESIONÁLNÍ VERZE
export async function scrapePage(url: string): Promise<ScrapedPage> {
  let browser: Browser | null = null;

  try {
    const isVercel =
      process.env.VERCEL === "1" || process.env.AWS_LAMBDA_FUNCTION_VERSION;

    console.log(`[Scraper] Starting scrape for: ${url}`);
    console.log(`[Scraper] Environment: ${isVercel ? "Vercel" : "Local"}`);

    if (isVercel) {
      // Vercel/Lambda prostředí
      const execPath = await chromium.executablePath();
      console.log(`[Scraper] Chromium path: ${execPath}`);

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
      // Lokální vývoj
      browser = await puppeteer.launch({
        headless: true,
        executablePath:
          "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        args: ["--no-sandbox", "--disable-setuid-sandbox"],
        defaultViewport: { width: 1920, height: 1080 },
      });
    }

    console.log(`[Scraper] Browser launched successfully`);
    const page = await browser.newPage();

    await page.setUserAgent(
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
    );

    // Navigace s čekáním na síť
    await page.goto(url, {
      waitUntil: "networkidle2",
      timeout: 45000,
    });

    // Počkej na DOM
    await page.waitForSelector("body", { timeout: 5000 }).catch(() => {});

    // Auto-scroll pro lazy loading
    const totalHeight = await autoScroll(page);

    // Počkej na animace
    await new Promise((resolve) => setTimeout(resolve, 1000));

    // Scroll zpět nahoru
    await page.evaluate(() => window.scrollTo(0, 0));
    await new Promise((resolve) => setTimeout(resolve, 300));

    // PROFESIONÁLNÍ EXTRAKCE - projde celý DOM
    const scrapedData = await page.evaluate(() => {
      // Helper funkce
      function getSelector(el: Element): string {
        if (el.id) return `#${CSS.escape(el.id)}`;

        const path: string[] = [];
        let current: Element | null = el;

        while (current && current !== document.body) {
          let selector = current.tagName.toLowerCase();

          if (current.id) {
            selector = `#${CSS.escape(current.id)}`;
            path.unshift(selector);
            break;
          }

          if (current.className && typeof current.className === "string") {
            const classes = current.className.trim().split(/\s+/).slice(0, 2);
            if (classes.length > 0 && classes[0]) {
              selector += "." + classes.map((c) => CSS.escape(c)).join(".");
            }
          }

          const parent = current.parentElement;
          if (parent) {
            const siblings = Array.from(parent.children).filter(
              (c) => c.tagName === current!.tagName,
            );
            if (siblings.length > 1) {
              const index = siblings.indexOf(current) + 1;
              selector += `:nth-of-type(${index})`;
            }
          }

          path.unshift(selector);
          current = current.parentElement;
        }

        return path.join(" > ");
      }

      function isVisible(el: Element): boolean {
        const style = window.getComputedStyle(el);
        const rect = el.getBoundingClientRect();
        return (
          style.display !== "none" &&
          style.visibility !== "hidden" &&
          parseFloat(style.opacity) > 0 &&
          rect.width > 0 &&
          rect.height > 0
        );
      }

      function extractText(el: Element): string {
        const clone = el.cloneNode(true) as Element;
        // Odstraň scripty a styly
        clone
          .querySelectorAll("script, style, noscript")
          .forEach((s) => s.remove());
        return clone.textContent?.trim().replace(/\s+/g, " ") || "";
      }

      function extractImages(el: Element): string[] {
        const images: string[] = [];
        el.querySelectorAll("img").forEach((img) => {
          const src = img.src || img.dataset.src || img.dataset.lazySrc;
          if (src && !src.includes("data:") && !src.includes("placeholder")) {
            images.push(src);
          }
        });
        return images;
      }

      function extractLinks(
        el: Element,
      ): Array<{ text: string; href: string; isButton?: boolean }> {
        const links: Array<{ text: string; href: string; isButton?: boolean }> =
          [];
        el.querySelectorAll("a").forEach((a) => {
          const href = a.href;
          const text = a.textContent?.trim() || "";
          if (href && text && !href.startsWith("javascript:")) {
            const classes = a.className?.toLowerCase() || "";
            const isButton =
              classes.includes("btn") ||
              classes.includes("button") ||
              a.querySelector("button") !== null ||
              classes.includes("cta");
            links.push({ text, href, isButton });
          }
        });
        return links;
      }

      function getBackgroundImage(el: Element): string | undefined {
        const style = window.getComputedStyle(el);
        const bg = style.backgroundImage;
        if (bg && bg !== "none") {
          const match = bg.match(/url\(["']?(.+?)["']?\)/);
          return match?.[1];
        }
        return undefined;
      }

      function detectType(
        el: Element,
        content: {
          title?: string;
          text?: string;
          images?: string[];
          links?: Array<{ isButton?: boolean }>;
          items?: unknown[];
          video?: string;
          form?: unknown;
        },
      ): string {
        const tag = el.tagName.toLowerCase();
        const classes = (el.className?.toString() || "").toLowerCase();
        const id = (el.id || "").toLowerCase();
        const rect = el.getBoundingClientRect();
        const isTopOfPage = rect.top < window.innerHeight;
        const hasLargeImage = content.images && content.images.length > 0;
        const hasButton = content.links?.some((l) => l.isButton);
        const textLength = (content.text || "").length;

        // Navigation
        if (
          tag === "nav" ||
          classes.includes("nav") ||
          classes.includes("menu") ||
          id.includes("nav")
        ) {
          return "navigation";
        }

        // Header
        if (
          tag === "header" ||
          classes.includes("header") ||
          id.includes("header")
        ) {
          return "header";
        }

        // Footer
        if (
          tag === "footer" ||
          classes.includes("footer") ||
          id.includes("footer")
        ) {
          return "footer";
        }

        // Form
        if (content.form || el.querySelector("form")) {
          return "form";
        }

        // Video
        if (
          content.video ||
          el.querySelector(
            'video, iframe[src*="youtube"], iframe[src*="vimeo"]',
          )
        ) {
          return "video";
        }

        // Hero - první velká sekce s obrázkem/pozadím a titulkem
        if (
          isTopOfPage &&
          rect.height > 300 &&
          (hasLargeImage || getBackgroundImage(el)) &&
          content.title
        ) {
          return "hero";
        }
        if (
          classes.includes("hero") ||
          classes.includes("banner") ||
          classes.includes("jumbotron")
        ) {
          return "hero";
        }

        // FAQ
        if (
          classes.includes("faq") ||
          classes.includes("accordion") ||
          el.querySelectorAll('details, [class*="accordion"]').length > 0
        ) {
          return "faq";
        }

        // Testimonials
        if (
          classes.includes("testimonial") ||
          classes.includes("review") ||
          classes.includes("quote")
        ) {
          return "testimonials";
        }

        // Gallery
        if (
          classes.includes("gallery") ||
          classes.includes("portfolio") ||
          (content.images && content.images.length >= 4)
        ) {
          return "gallery";
        }

        // Cards - více opakujících se položek
        if (content.items && content.items.length >= 2) {
          return "cards";
        }
        if (
          classes.includes("card") ||
          classes.includes("service") ||
          classes.includes("feature")
        ) {
          return "cards";
        }

        // CTA
        if (
          classes.includes("cta") ||
          classes.includes("call-to-action") ||
          (hasButton && textLength < 200 && content.title)
        ) {
          return "cta";
        }

        // Text with image
        if (hasLargeImage && textLength > 100) {
          return "text_with_image";
        }

        // Text only
        if (textLength > 50) {
          return "text";
        }

        return "unknown";
      }

      function extractItems(
        el: Element,
      ): Array<{ title?: string; text?: string; image?: string }> {
        const items: Array<{ title?: string; text?: string; image?: string }> =
          [];

        // Hledej opakující se struktury
        const candidates = [
          ".card",
          ".item",
          ".service",
          ".feature",
          ".box",
          '[class*="card"]',
          '[class*="item"]',
          '[class*="col-"]',
          "li",
          "article",
        ];

        for (const selector of candidates) {
          const elements = el.querySelectorAll(selector);
          if (elements.length >= 2 && elements.length <= 20) {
            elements.forEach((item) => {
              const title = item
                .querySelector("h2, h3, h4, h5, .title, strong")
                ?.textContent?.trim();
              const text = item
                .querySelector("p, .text, .description")
                ?.textContent?.trim();
              const img = item.querySelector("img");
              const image = img?.src || img?.dataset.src;

              if (title || text) {
                items.push({ title, text, image });
              }
            });
            if (items.length > 0) break;
          }
        }

        return items;
      }

      function extractVideo(el: Element): string | undefined {
        const video = el.querySelector("video");
        if (video?.src) return video.src;

        const iframe = el.querySelector(
          'iframe[src*="youtube"], iframe[src*="vimeo"]',
        );
        if (iframe) return iframe.getAttribute("src") || undefined;

        return undefined;
      }

      function extractForm(
        el: Element,
      ): ScrapedSection["content"]["form"] | undefined {
        const form = el.querySelector("form");
        if (!form) return undefined;

        const fields: Array<{
          name: string;
          type: string;
          placeholder?: string;
        }> = [];
        form.querySelectorAll("input, textarea, select").forEach((input) => {
          const inp = input as HTMLInputElement;
          if (inp.type !== "hidden" && inp.type !== "submit") {
            fields.push({
              name: inp.name || inp.id || "",
              type: inp.type || "text",
              placeholder: inp.placeholder,
            });
          }
        });

        return {
          action: form.action,
          method: form.method,
          fields,
        };
      }

      // Hlavní logika - najdi všechny vizuální bloky
      interface SectionData {
        selector: string;
        tagName: string;
        boundingBox: { x: number; y: number; width: number; height: number };
        type: string;
        content: {
          title?: string;
          subtitle?: string;
          text?: string;
          html?: string;
          image?: string;
          images?: string[];
          backgroundImage?: string;
          links?: Array<{ text: string; href: string; isButton?: boolean }>;
          items?: Array<{ title?: string; text?: string; image?: string }>;
          video?: string;
          form?: {
            action?: string;
            method?: string;
            fields?: Array<{
              name: string;
              type: string;
              placeholder?: string;
            }>;
          };
        };
        styles: {
          backgroundColor?: string;
          backgroundImage?: string;
          color?: string;
          fontSize?: string;
          textAlign?: string;
        };
        children: number;
        depth: number;
      }

      const sections: SectionData[] = [];
      const processedRects = new Set<string>();

      // Strategie 1: Hledej významné kontejnery
      const significantSelectors = [
        // Sémantické elementy
        "body > header",
        "body > nav",
        "body > main",
        "body > footer",
        "body > aside",
        "header",
        "nav",
        "main",
        "footer",
        "article",
        "section",
        "aside",
        // Přímí potomci main/body
        "main > *",
        "body > div",
        "#page > *",
        "#wrapper > *",
        ".wrapper > *",
        "#content > *",
        ".content > *",
        "#main > *",
        ".main > *",
        // WordPress/Builders
        ".elementor-section",
        ".elementor-section-wrap > *",
        ".wp-block-group",
        ".wp-block-cover",
        ".wp-block-columns",
        ".vc_row",
        ".et_pb_section",
        ".fl-row",
        // Obecné sekce
        '[class*="section"]',
        '[class*="Section"]',
        '[class*="block"]',
        '[class*="Block"]',
        '[class*="container"]:not(.container > .container)',
        '[class*="wrapper"]:not(.wrapper > .wrapper)',
      ];

      significantSelectors.forEach((selector) => {
        try {
          document.querySelectorAll(selector).forEach((el) => {
            if (!isVisible(el)) return;

            const rect = el.getBoundingClientRect();
            const rectKey = `${Math.round(rect.top)}-${Math.round(rect.height)}`;

            // Skip malé nebo duplicitní
            if (rect.height < 80 || rect.width < 200) return;
            if (processedRects.has(rectKey)) return;

            // Skip pokud je uvnitř už zpracované sekce
            let parent = el.parentElement;
            let skipNested = false;
            while (parent && parent !== document.body) {
              const parentRect = parent.getBoundingClientRect();
              const parentKey = `${Math.round(parentRect.top)}-${Math.round(parentRect.height)}`;
              if (processedRects.has(parentKey)) {
                // Ale pokud je to významně odlišná sekce, přidej ji
                if (Math.abs(rect.height - parentRect.height) < 50) {
                  skipNested = true;
                  break;
                }
              }
              parent = parent.parentElement;
            }
            if (skipNested) return;

            // Skip navigace, popupy, cookies
            const classes = (el.className?.toString() || "").toLowerCase();
            const id = (el.id || "").toLowerCase();
            const skipPatterns = [
              "cookie",
              "popup",
              "modal",
              "overlay",
              "lightbox",
              "sidebar",
              "widget-area",
            ];
            if (skipPatterns.some((p) => classes.includes(p) || id.includes(p)))
              return;

            processedRects.add(rectKey);

            // Extrahuj obsah
            const title = el.querySelector("h1, h2, h3")?.textContent?.trim();
            const subtitle = el
              .querySelector("h2 + h3, h1 + h2, .subtitle, .subheading")
              ?.textContent?.trim();
            const text = extractText(el).substring(0, 2000);
            const images = extractImages(el);
            const links = extractLinks(el);
            const items = extractItems(el);
            const video = extractVideo(el);
            const form = extractForm(el);
            const backgroundImage = getBackgroundImage(el);

            const style = window.getComputedStyle(el);

            const content = {
              title: title !== subtitle ? title : undefined,
              subtitle,
              text: text.length > 20 ? text : undefined,
              html: el.innerHTML.substring(0, 5000),
              image: images[0],
              images: images.length > 1 ? images : undefined,
              backgroundImage,
              links: links.length > 0 ? links : undefined,
              items: items.length > 0 ? items : undefined,
              video,
              form,
            };

            const type = detectType(el, content);

            sections.push({
              selector: getSelector(el),
              tagName: el.tagName.toLowerCase(),
              boundingBox: {
                x: Math.round(rect.x),
                y: Math.round(rect.y + window.scrollY),
                width: Math.round(rect.width),
                height: Math.round(rect.height),
              },
              type,
              content,
              styles: {
                backgroundColor: style.backgroundColor,
                backgroundImage:
                  style.backgroundImage !== "none"
                    ? style.backgroundImage
                    : undefined,
                color: style.color,
                fontSize: style.fontSize,
                textAlign: style.textAlign,
              },
              children: el.children.length,
              depth: getSelector(el).split(">").length,
            });
          });
        } catch {
          // Ignore invalid selectors
        }
      });

      // Seřaď podle Y pozice
      sections.sort((a, b) => a.boundingBox.y - b.boundingBox.y);

      // ============ ARTICLE EXTRACTION ============
      // Detect if this is an article/blog post page
      function detectPageType(): "article" | "landing" | "unknown" {
        // Check for article indicators
        const hasArticleTag = !!document.querySelector("article");
        const hasPostClass = !!document.querySelector(
          '[class*="post-content"], [class*="article-content"], [class*="entry-content"], [class*="blog-post"], .post, .single-post',
        );
        const hasStructuredData =
          !!document.querySelector('script[type="application/ld+json"]');
        const hasPublishDate = !!document.querySelector(
          'time[datetime], [class*="date"], [class*="published"]',
        );
        const ogType =
          document
            .querySelector('meta[property="og:type"]')
            ?.getAttribute("content") || "";

        // Strong indicators of article
        if (
          ogType === "article" ||
          (hasArticleTag && hasPublishDate) ||
          hasPostClass
        ) {
          return "article";
        }

        // Check for landing page indicators
        const hasHeroSection = !!document.querySelector(
          '[class*="hero"], [class*="banner"], [class*="jumbotron"]',
        );
        const hasMultipleCTAs =
          document.querySelectorAll('[class*="cta"], [class*="call-to-action"]')
            .length >= 2;

        if (hasHeroSection || hasMultipleCTAs) {
          return "landing";
        }

        return "unknown";
      }

      function extractArticleContent(): {
        html: string;
        text: string;
        images: Array<{
          src: string;
          alt?: string;
          width?: number;
          height?: number;
        }>;
        author?: string;
        publishDate?: string;
        categories?: string[];
        tags?: string[];
      } | null {
        // Try to find article content container
        const contentSelectors = [
          "article .entry-content",
          "article .post-content",
          "article .article-content",
          ".post-content",
          ".entry-content",
          ".article-content",
          ".blog-content",
          ".single-post-content",
          "article",
          '[itemprop="articleBody"]',
          ".content-area article",
          "main article",
          "#content article",
        ];

        let contentEl: Element | null = null;

        for (const selector of contentSelectors) {
          const el = document.querySelector(selector);
          if (el) {
            // Verify it has substantial content
            const text = el.textContent?.trim() || "";
            if (text.length > 200) {
              contentEl = el;
              break;
            }
          }
        }

        if (!contentEl) return null;

        // Clone and clean up the content
        const clone = contentEl.cloneNode(true) as HTMLElement;

        // Remove unwanted elements
        const removeSelectors = [
          "script",
          "style",
          "noscript",
          "iframe:not([src*='youtube']):not([src*='vimeo'])",
          ".share-buttons",
          ".social-share",
          ".related-posts",
          ".post-navigation",
          ".comments",
          ".comment-form",
          ".sidebar",
          ".advertisement",
          ".ad-container",
          '[class*="cookie"]',
          '[class*="popup"]',
          '[class*="newsletter"]',
          "nav",
          "header:not(.article-header)",
          "footer",
        ];

        removeSelectors.forEach((sel) => {
          clone.querySelectorAll(sel).forEach((el) => el.remove());
        });

        // Extract images with full URLs
        const images: Array<{
          src: string;
          alt?: string;
          width?: number;
          height?: number;
        }> = [];
        clone.querySelectorAll("img").forEach((img) => {
          const src =
            img.src ||
            img.dataset.src ||
            img.dataset.lazySrc ||
            img.getAttribute("data-original");
          if (
            src &&
            !src.includes("data:") &&
            !src.includes("placeholder") &&
            !src.includes("avatar") &&
            !src.includes("logo")
          ) {
            images.push({
              src: src.startsWith("http")
                ? src
                : new URL(src, window.location.origin).href,
              alt: img.alt || undefined,
              width: img.naturalWidth || img.width || undefined,
              height: img.naturalHeight || img.height || undefined,
            });
          }
        });

        // Get HTML content
        const html = clone.innerHTML;

        // Get plain text
        const text = clone.textContent?.trim().replace(/\s+/g, " ") || "";

        // Extract metadata
        let author: string | undefined;
        const authorEl = document.querySelector(
          '[rel="author"], [class*="author"] a, [itemprop="author"], .post-author',
        );
        if (authorEl) {
          author = authorEl.textContent?.trim();
        }

        let publishDate: string | undefined;
        const dateEl = document.querySelector(
          "time[datetime], [class*='date'], [itemprop='datePublished']",
        ) as HTMLTimeElement | null;
        if (dateEl) {
          publishDate = dateEl.dateTime || dateEl.textContent?.trim();
        }

        // Extract categories and tags
        const categories: string[] = [];
        document
          .querySelectorAll(
            '[rel="category"], [class*="category"] a, .cat-links a',
          )
          .forEach((el) => {
            const cat = el.textContent?.trim();
            if (cat) categories.push(cat);
          });

        const tags: string[] = [];
        document
          .querySelectorAll('[rel="tag"], [class*="tag"] a, .tag-links a')
          .forEach((el) => {
            const tag = el.textContent?.trim();
            if (tag) tags.push(tag);
          });

        return {
          html,
          text,
          images,
          author,
          publishDate,
          categories: categories.length > 0 ? categories : undefined,
          tags: tags.length > 0 ? tags : undefined,
        };
      }

      const pageType = detectPageType();
      const articleContent =
        pageType === "article" || pageType === "unknown"
          ? extractArticleContent()
          : null;

      // Meta info
      const meta = {
        title: document.title,
        metaDescription:
          document
            .querySelector('meta[name="description"]')
            ?.getAttribute("content") || undefined,
        favicon:
          (document.querySelector('link[rel="icon"]') as HTMLLinkElement)
            ?.href ||
          (
            document.querySelector(
              'link[rel="shortcut icon"]',
            ) as HTMLLinkElement
          )?.href,
        ogImage:
          document
            .querySelector('meta[property="og:image"]')
            ?.getAttribute("content") || undefined,
        totalHeight: document.body.scrollHeight,
        viewport: { width: window.innerWidth, height: window.innerHeight },
      };

      return { sections, meta, pageType, articleContent };
    });

    // Převeď na finální formát
    const sections: ScrapedSection[] = scrapedData.sections.map((s, index) => ({
      id: `section-${index + 1}`,
      type: s.type as ScrapedSection["type"],
      order: index + 1,
      selector: s.selector,
      tagName: s.tagName,
      boundingBox: s.boundingBox,
      content: s.content,
      styles: s.styles,
      children: s.children,
      depth: s.depth,
    }));

    // Filtruj prázdné sekce
    const filteredSections = sections.filter(
      (s) =>
        s.content.title ||
        s.content.text ||
        (s.content.images && s.content.images.length > 0) ||
        (s.content.items && s.content.items.length > 0) ||
        s.content.video ||
        s.content.form,
    );

    const urlObj = new URL(url);
    const slug =
      urlObj.pathname === "/"
        ? "homepage"
        : urlObj.pathname.replace(/^\/|\/$/g, "").replace(/\//g, "-");

    return {
      url,
      slug,
      title: scrapedData.meta.title,
      metaDescription: scrapedData.meta.metaDescription,
      favicon: scrapedData.meta.favicon,
      ogImage: scrapedData.meta.ogImage,
      sections: filteredSections,
      totalHeight: totalHeight,
      viewport: scrapedData.meta.viewport,
      pageType: scrapedData.pageType,
      articleContent: scrapedData.articleContent || undefined,
    };
  } finally {
    if (browser) {
      await browser.close();
    }
  }
}

// Scraping celého webu (více stránek)
export async function scrapeWebsite(
  baseUrl: string,
  paths: string[] = ["/"],
): Promise<ScrapeResult> {
  const pages: ScrapedPage[] = [];

  for (const path of paths) {
    const fullUrl = new URL(path, baseUrl).toString();
    try {
      const page = await scrapePage(fullUrl);
      pages.push(page);
    } catch (error) {
      console.error(`Error scraping ${fullUrl}:`, error);
    }
  }

  return {
    sourceUrl: baseUrl,
    scrapedAt: new Date().toISOString(),
    pages,
  };
}

export async function scanPageLinks(
  url: string,
): Promise<{ url: string; title: string }[]> {
  let browser: Browser | null = null;
  try {
    const isVercel =
      process.env.VERCEL === "1" || process.env.AWS_LAMBDA_FUNCTION_VERSION;

    if (isVercel) {
      const execPath = await chromium.executablePath();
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

    const page = await browser.newPage();
    await page.setUserAgent(
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
    );

    await page.goto(url, { waitUntil: "networkidle2", timeout: 45000 });

    const links = await page.evaluate((pageUrl) => {
      const urlObj = new URL(pageUrl);
      const origin = urlObj.origin;

      const anchors = Array.from(document.querySelectorAll("a"));
      const uniqueLinks = new Map();

      anchors.forEach((a) => {
        const href = a.href;
        const text = a.textContent?.trim() || a.title || "";

        if (
          href &&
          href.startsWith(origin) &&
          !href.includes("#") &&
          !href.startsWith("javascript:")
        ) {
          // Remove trailing slash for uniqueness check
          const normalized = href.replace(/\/$/, "");

          // Exclude common non-article links
          if (
            !normalized.includes("/wp-admin") &&
            !normalized.includes("/wp-login")
          ) {
            if (!uniqueLinks.has(normalized)) {
              uniqueLinks.set(normalized, { url: href, title: text || href });
            } else {
              // Update title if we have a better one
              const current = uniqueLinks.get(normalized);
              if (!current.title && text) {
                current.title = text;
                uniqueLinks.set(normalized, current);
              }
            }
          }
        }
      });

      return Array.from(uniqueLinks.values());
    }, url);

    return links;
  } finally {
    if (browser) await browser.close();
  }
}
