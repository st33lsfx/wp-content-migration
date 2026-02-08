"use client";

import { useState, useCallback, useEffect } from "react";
import { ScrapedSection, ScrapedPage } from "@/lib/scraper";
import { defaultBlockMappings } from "@/lib/acf-mapper";

interface ScrapeResult {
  sourceUrl: string;
  scrapedAt: string;
  pages: ScrapedPage[];
}

// Typy sekcí pro dropdown - rozšířené
const SECTION_TYPES: Array<{ value: ScrapedSection["type"]; label: string }> = [
  { value: "hero", label: "Hero sekce" },
  { value: "header", label: "Header" },
  { value: "navigation", label: "Navigace" },
  { value: "text", label: "Textový blok" },
  { value: "text_with_image", label: "Text s obrázkem" },
  { value: "cards", label: "Karty / Služby" },
  { value: "cta", label: "Call to Action" },
  { value: "testimonials", label: "Reference" },
  { value: "faq", label: "FAQ / Accordion" },
  { value: "gallery", label: "Galerie" },
  { value: "video", label: "Video" },
  { value: "form", label: "Formulář" },
  { value: "footer", label: "Footer" },
  { value: "unknown", label: "Obecný obsah" },
];

// Mapping sekce -> custom nastavení
interface SectionMapping {
  type: ScrapedSection["type"];
  blockName: string;
}

interface WpSettings {
  url: string;
  username: string;
  appPassword: string;
}

interface WpPage {
  id: number;
  title: { rendered: string };
  slug: string;
  link: string;
}

interface WpPostType {
  slug: string;
  name: string;
  rest_base: string;
  hierarchical: boolean;
}

interface WpAcfFieldGroup {
  key: string;
  title: string;
  fields: Array<{
    key: string;
    name: string;
    label: string;
    type: string;
  }>;
}

interface ScannedLink {
  url: string;
  title: string;
  depth?: number;
}

export default function Home() {
  // Tabs
  const [activeTab, setActiveTab] = useState<"manual" | "batch">("manual");

  // Multi-URL input
  const [urls, setUrls] = useState<string[]>([""]);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<ScrapeResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selectedPage, setSelectedPage] = useState<ScrapedPage | null>(null);
  const [exportData, setExportData] = useState<string | null>(null);

  // Batch State
  const [scanUrl, setScanUrl] = useState("");
  const [scanning, setScanning] = useState(false);
  const [scannedLinks, setScannedLinks] = useState<ScannedLink[]>([]);
  const [selectedLinkUrls, setSelectedLinkUrls] = useState<Set<string>>(
    new Set(),
  );
  const [batchProgress, setBatchProgress] = useState<{
    done: number;
    total: number;
    logs: string[];
  } | null>(null);
  const [isBatchRunning, setIsBatchRunning] = useState(false);

  // Full Site Crawler
  const [crawlMode, setCrawlMode] = useState<"links" | "fullsite">("links");
  const [crawling, setCrawling] = useState(false);
  const [crawlMaxPages, setCrawlMaxPages] = useState(50);
  const [saveToLibrary, setSaveToLibrary] = useState(false);
  const [libraryProgress, setLibraryProgress] = useState<{
    done: number;
    total: number;
    logs: string[];
  } | null>(null);

  // WP Integration State
  const [showSettings, setShowSettings] = useState(false);
  const [wpSettings, setWpSettings] = useState<WpSettings>({
    url: "",
    username: "",
    appPassword: "",
  });
  const [wpConnected, setWpConnected] = useState(false);
  const [wpPages, setWpPages] = useState<WpPage[]>([]);
  const [wpPostTypes, setWpPostTypes] = useState<WpPostType[]>([]);
  const [wpAcfFields, setWpAcfFields] = useState<WpAcfFieldGroup[]>([]);
  const [loadingWp, setLoadingWp] = useState(false);

  // Import Options
  const [importMode, setImportMode] = useState<"json" | "direct">("direct");
  const [targetPageId, setTargetPageId] = useState<number | "new">("new");
  const [importStrategy, setImportStrategy] = useState<
    "blocks" | "meta" | "assistant"
  >("blocks");
  const [importStatus, setImportStatus] = useState<
    "idle" | "importing" | "success" | "error"
  >("idle");
  const [importMessage, setImportMessage] = useState("");

  // Batch Options
  const [batchPostType, setBatchPostType] = useState<string>("post");
  const [batchImportStrategy, setBatchImportStrategy] = useState<
    "blocks" | "html" | "article" | "acf_meta"
  >("article");
  const [selectedAcfGroup, setSelectedAcfGroup] = useState<string>("");

  // Custom mappings pro sekce
  const [sectionMappings, setSectionMappings] = useState<
    Record<string, SectionMapping>
  >({});

  // Load settings on mount
  useEffect(() => {
    const saved = localStorage.getItem("wpcm_settings");
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        setWpSettings(parsed);
        if (parsed.url && parsed.appPassword) {
          verifyWpConnection(parsed);
        }
      } catch (e) {
        // ignore
      }
    }
  }, []);

  const verifyWpConnection = async (settings: WpSettings) => {
    try {
      setLoadingWp(true);
      const response = await fetch("/api/wp-proxy", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: settings.url,
          endpoint: "/wp/v2/users/me",
          method: "GET",
          auth: {
            username: settings.username,
            password: settings.appPassword,
          },
        }),
      });

      if (response.ok) {
        setWpConnected(true);
        // Load pages, post types and ACF fields
        loadWpPages(settings);
        loadWpPostTypes(settings);
        loadWpAcfFields(settings);
      } else {
        setWpConnected(false);
      }
    } catch (e) {
      setWpConnected(false);
    } finally {
      setLoadingWp(false);
    }
  };

  const loadWpPages = async (settings: WpSettings) => {
    try {
      const response = await fetch("/api/wp-proxy", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: settings.url,
          endpoint: "/wp/v2/pages?per_page=100",
          method: "GET",
          auth: {
            username: settings.username,
            password: settings.appPassword,
          },
        }),
      });

      if (response.ok) {
        const pages = await response.json();
        // Ensure pages is always an array
        setWpPages(Array.isArray(pages) ? pages : []);
      }
    } catch (e) {
      console.error("Failed to load pages", e);
      setWpPages([]);
    }
  };

  const loadWpPostTypes = async (settings: WpSettings) => {
    try {
      const response = await fetch("/api/wp-proxy", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: settings.url,
          endpoint: "/wp/v2/types",
          method: "GET",
          auth: {
            username: settings.username,
            password: settings.appPassword,
          },
        }),
      });

      if (response.ok) {
        const types = await response.json();
        // Ensure types is an object before processing
        if (types && typeof types === 'object' && !Array.isArray(types)) {
          // Convert object to array and filter out built-in types we don't want
          const excludeTypes = ["attachment", "nav_menu_item", "wp_block", "wp_template", "wp_template_part", "wp_navigation"];
          const postTypesArray: WpPostType[] = Object.values(types)
            .filter((t: any) => t && !excludeTypes.includes(t.slug) && t.rest_base)
            .map((t: any) => ({
              slug: t.slug,
              name: t.name,
              rest_base: t.rest_base,
              hierarchical: t.hierarchical,
            }));
          setWpPostTypes(postTypesArray);
        } else {
          setWpPostTypes([]);
        }
      }
    } catch (e) {
      console.error("Failed to load post types", e);
      setWpPostTypes([]);
    }
  };

  const loadWpAcfFields = async (settings: WpSettings) => {
    try {
      // Try to load ACF field groups via custom endpoint (requires our plugin to expose this)
      const response = await fetch("/api/wp-proxy", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: settings.url,
          endpoint: "/wpcm/v1/acf-fields",
          method: "GET",
          auth: {
            username: settings.username,
            password: settings.appPassword,
          },
        }),
      });

      if (response.ok) {
        const fields = await response.json();
        // Ensure fields is always an array
        setWpAcfFields(Array.isArray(fields) ? fields : []);
      }
    } catch (e) {
      console.error("Failed to load ACF fields", e);
      setWpAcfFields([]);
    }
  };

  const saveSettings = (e: React.FormEvent) => {
    e.preventDefault();
    localStorage.setItem("wpcm_settings", JSON.stringify(wpSettings));
    verifyWpConnection(wpSettings);
    setShowSettings(false);
  };

  // ... (URL handlers same as before)
  const addUrl = () => setUrls([...urls, ""]);
  const removeUrl = (index: number) => {
    if (urls.length > 1) setUrls(urls.filter((_, i) => i !== index));
  };
  const updateUrl = (index: number, value: string) => {
    const newUrls = [...urls];
    newUrls[index] = value;
    setUrls(newUrls);
  };

  // ... (Mapping handlers same as before)
  const getMappingKey = (pageSlug: string, sectionId: string) =>
    `${pageSlug}:${sectionId}`;

  const getSectionMapping = (
    pageSlug: string,
    section: ScrapedSection,
  ): SectionMapping => {
    const key = getMappingKey(pageSlug, section.id);
    return (
      sectionMappings[key] || {
        type: section.type,
        blockName:
          defaultBlockMappings[section.type]?.blockName || "acf/content-block",
      }
    );
  };

  const updateSectionType = (
    pageSlug: string,
    sectionId: string,
    newType: ScrapedSection["type"],
  ) => {
    const key = getMappingKey(pageSlug, sectionId);
    const current = sectionMappings[key] || {
      type: newType,
      blockName:
        defaultBlockMappings[newType]?.blockName || "acf/content-block",
    };
    setSectionMappings({
      ...sectionMappings,
      [key]: {
        ...current,
        type: newType,
        blockName:
          defaultBlockMappings[newType]?.blockName || current.blockName,
      },
    });
  };

  const updateSectionBlockName = (
    pageSlug: string,
    sectionId: string,
    blockName: string,
  ) => {
    const key = getMappingKey(pageSlug, sectionId);
    const current = sectionMappings[key];
    if (current) {
      setSectionMappings({
        ...sectionMappings,
        [key]: { ...current, blockName },
      });
    } else {
      const page = result?.pages.find((p) => p.slug === pageSlug);
      const section = page?.sections.find((s) => s.id === sectionId);
      if (section) {
        setSectionMappings({
          ...sectionMappings,
          [key]: { type: section.type, blockName },
        });
      }
    }
  };

  // Scrape Handler for Manual
  const handleScrape = async () => {
    const validUrls = urls.filter((url) => url.trim());
    if (validUrls.length === 0) return;

    setLoading(true);
    setError(null);
    setResult(null);
    setExportData(null);
    setSectionMappings({});

    try {
      const response = await fetch("/api/scrape", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ urls: validUrls }),
      });

      const data = await response.json();
      if (!response.ok)
        throw new Error(data.error || data.details || "Chyba při scrapování");

      setResult(data.data);
      if (data.data.pages.length > 0) setSelectedPage(data.data.pages[0]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Neznámá chyba");
    } finally {
      setLoading(false);
    }
  };

  // SCAN Handler (single page links)
  const handleScan = async () => {
    if (!scanUrl.trim()) return;
    setScanning(true);
    setError(null);
    setScannedLinks([]);

    try {
      const response = await fetch("/api/scan-links", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: scanUrl }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Scan failed");

      // Ensure links is always an array
      const links = Array.isArray(data.links) ? data.links : [];
      setScannedLinks(links);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Scan failed");
      setScannedLinks([]);
    } finally {
      setScanning(false);
    }
  };

  // FULL SITE CRAWL Handler
  const handleFullCrawl = async () => {
    if (!scanUrl.trim()) return;
    setCrawling(true);
    setError(null);
    setScannedLinks([]);

    try {
      const response = await fetch("/api/crawl-site", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: scanUrl,
          maxPages: crawlMaxPages,
          maxDepth: 3
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Crawl failed");

      // Ensure links is always an array
      const links = Array.isArray(data.links) ? data.links : [];
      setScannedLinks(links);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Crawl failed");
      setScannedLinks([]);
    } finally {
      setCrawling(false);
    }
  };

  // Save to Content Library
  const handleSaveToLibrary = async () => {
    if (selectedLinkUrls.size === 0) return;
    if (!wpConnected) return;

    setIsBatchRunning(true);
    const urlsToProcess = Array.from(selectedLinkUrls);
    setLibraryProgress({ done: 0, total: urlsToProcess.length, logs: [] });

    const addLog = (msg: string) => {
      setLibraryProgress((prev) =>
        prev ? { ...prev, logs: [...prev.logs, msg] } : null
      );
    };

    const scrapedPages: ScrapedPage[] = [];

    try {
      // Step 1: Scrape all selected URLs
      for (let i = 0; i < urlsToProcess.length; i++) {
        const url = urlsToProcess[i];
        addLog(`⏳ Scrapuji (${i + 1}/${urlsToProcess.length}): ${url}`);

        try {
          const scrapeRes = await fetch("/api/scrape", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ urls: [url] }),
          });
          const scrapeData = await scrapeRes.json();

          if (scrapeRes.ok && scrapeData.data?.pages?.[0]) {
            scrapedPages.push(scrapeData.data.pages[0]);
            addLog(`✅ Naskrápováno: ${scrapeData.data.pages[0].title || url}`);
          } else {
            addLog(`❌ Chyba: ${scrapeData.error || "Unknown"}`);
          }
        } catch (err) {
          addLog(`❌ Chyba při scrapování: ${String(err)}`);
        }

        setLibraryProgress((prev) => (prev ? { ...prev, done: i + 1 } : null));
      }

      // Step 2: Save all scraped pages to Content Library
      if (scrapedPages.length > 0) {
        addLog(`📦 Ukládám ${scrapedPages.length} stránek do Content Library...`);

        const saveRes = await fetch("/api/save-to-library", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            pages: scrapedPages,
            wpUrl: wpSettings.url,
            auth: {
              username: wpSettings.username,
              password: wpSettings.appPassword,
            },
          }),
        });
        const saveData = await saveRes.json();

        if (saveRes.ok) {
          addLog(`🎉 Úspěšně uloženo ${scrapedPages.length} stránek do Content Library!`);
        } else {
          addLog(`❌ Chyba při ukládání: ${saveData.error}`);
        }
      } else {
        addLog(`⚠️ Žádné stránky k uložení`);
      }
    } catch (e) {
      addLog(`💥 Kritická chyba: ${String(e)}`);
    } finally {
      setIsBatchRunning(false);
    }
  };

  const toggleLinkSelection = (url: string) => {
    const newSet = new Set(selectedLinkUrls);
    if (newSet.has(url)) newSet.delete(url);
    else newSet.add(url);
    setSelectedLinkUrls(newSet);
  };

  const selectAllLinks = () => {
    if (!Array.isArray(scannedLinks)) return;
    if (selectedLinkUrls.size === scannedLinks.length) {
      setSelectedLinkUrls(new Set());
    } else {
      setSelectedLinkUrls(new Set(scannedLinks.map((l) => l.url)));
    }
  };

  const runBatchImport = async () => {
    if (selectedLinkUrls.size === 0) return;
    if (!wpConnected) return; // Should force connection

    setIsBatchRunning(true);
    const urlsToProcess = Array.from(selectedLinkUrls);
    setBatchProgress({ done: 0, total: urlsToProcess.length, logs: [] });

    const addLog = (msg: string) => {
      setBatchProgress((prev) =>
        prev ? { ...prev, logs: [...prev.logs, msg] } : null,
      );
    };

    try {
      for (let i = 0; i < urlsToProcess.length; i++) {
        const url = urlsToProcess[i];
        addLog(`⏳ Processing (${i + 1}/${urlsToProcess.length}): ${url}`);

        // 1. Scrape
        const scrapeRes = await fetch("/api/scrape", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ urls: [url] }),
        });
        const scrapeData = await scrapeRes.json();
        if (!scrapeRes.ok) {
          addLog(`❌ Scrape Error: ${scrapeData.error || "Unknown"}`);
          continue;
        }

        // 2. Transform (Prepare for WP)
        // We need to convert ScrapedSection[] -> ACF Blocks Structure (acfData)
        // We can use the /api/export endpoint for this, passing empty customMappings to use defaults.
        const pageData = scrapeData.data.pages[0];
        if (!pageData) {
          addLog(`❌ No page data found`);
          continue;
        }

        // Pass mapped type (default)
        const sections = Array.isArray(pageData.sections) ? pageData.sections : [];
        const mappedPageForExport = {
          ...pageData,
          sections: sections.map((s: any) => ({
            ...s,
            type: s.type, // Defaults used in API if no custom mapping provided
          })),
        };

        const exportRes = await fetch("/api/export", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            pages: [mappedPageForExport],
            customMappings: {}, // Use defaults
          }),
        });

        const exportResult = await exportRes.json();
        if (!exportRes.ok) {
          addLog(`❌ Transform Error: ${exportResult.error || "Unknown"}`);
          continue;
        }

        const preparedPage = exportResult.data.pages[0]; // Now has 'blocks' and 'acfData'

        // Log article detection
        if (preparedPage.pageType === "article" && preparedPage.articleContent) {
          addLog(`📝 Detected as article with ${preparedPage.articleContent.images?.length || 0} images`);
        }

        // 3. Import to WP
        const wpRes = await fetch("/api/wp-proxy", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            url: wpSettings.url,
            endpoint: "/wpcm/v1/import",
            method: "POST",
            auth: {
              username: wpSettings.username,
              password: wpSettings.appPassword,
            },
            data: {
              pages: [preparedPage],
              options: {
                importStrategy: batchImportStrategy, // Use selected strategy
                status: "draft",
                createPages: true,
                postType: batchPostType,
                downloadImages: true,
              },
            },
          }),
        });
        const wpResult = await wpRes.json();
        if (wpRes.ok && wpResult.created?.length > 0) {
          addLog(
            `✅ Imported ID: ${wpResult.created[0].id} (${wpResult.created[0].title})`,
          );
        } else {
          addLog(
            `❌ Import Error: ${wpResult.errors?.[0]?.message || "Unknown"}`,
          );
        }

        setBatchProgress((prev) => (prev ? { ...prev, done: i + 1 } : null));
      }
      addLog(`🎉 Batch Finished!`);
    } catch (e) {
      addLog(`💥 Critical Error: ${String(e)}`);
    } finally {
      setIsBatchRunning(false);
    }
  };

  // Prepare Data Helper
  const prepareExportData = () => {
    if (!result || !Array.isArray(result.pages)) return null;

    const customMappings: Record<
      string,
      Record<string, { blockName?: string; type?: string }>
    > = {};
    for (const [key, mapping] of Object.entries(sectionMappings)) {
      const [pageSlug, sectionId] = key.split(":");
      if (!customMappings[pageSlug]) customMappings[pageSlug] = {};
      customMappings[pageSlug][sectionId] = { blockName: mapping.blockName };
    }

    const modifiedPages = result.pages.map((page) => ({
      ...page,
      sections: Array.isArray(page.sections) ? page.sections.map((section) => ({
        ...section,
        type: getSectionMapping(page.slug, section).type,
      })) : [],
      targetPageId: targetPageId === "new" ? 0 : targetPageId, // Add target ID
    }));

    return { pages: modifiedPages, customMappings };
  };

  // JSON Export Handler
  const handleExport = async () => {
    const data = prepareExportData();
    if (!data) return;

    try {
      const response = await fetch("/api/export", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      });

      const resultData = await response.json();
      if (!response.ok)
        throw new Error(resultData.error || "Chyba při exportu");

      setExportData(JSON.stringify(resultData.data, null, 2));
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Neznámá chyba při exportu",
      );
    }
  };

  const handleDownload = useCallback(() => {
    if (!exportData) return;
    const blob = new Blob([exportData], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `acf-export-${new Date().toISOString().split("T")[0]}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, [exportData]);

  // Direct Import Handler
  const handleDirectImport = async () => {
    const data = prepareExportData();
    if (!data) return;

    // Get mapped data via export API logic first (to process ACF fields)
    try {
      setImportStatus("importing");
      setImportMessage("Připravuji data...");

      // 1. Convert to ACF structure
      const exportResponse = await fetch("/api/export", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      });
      const exportResult = await exportResponse.json();
      if (!exportResponse.ok) throw new Error("Chyba při přípravě dat");

      // 2. Send to WP
      setImportMessage("Odesílám do WordPressu...");
      const wpResponse = await fetch("/api/wp-proxy", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: wpSettings.url,
          endpoint: "/wpcm/v1/import",
          method: "POST",
          auth: {
            username: wpSettings.username,
            password: wpSettings.appPassword,
          },
          data: {
            pages: exportResult.data.pages,
            options: {
              importStrategy,
              status: "draft",
              createPages: targetPageId === "new",
            },
          },
        }),
      });

      const wpResult = await wpResponse.json();
      if (!wpResponse.ok)
        throw new Error(wpResult.message || "Chyba při importu do WP");

      if (wpResult.created && wpResult.created.length > 0) {
        setImportStatus("success");
        setImportMessage(
          `Úspěšně naimportováno ${wpResult.created.length} stránek!`,
        );
      } else if (wpResult.errors && wpResult.errors.length > 0) {
        throw new Error(wpResult.errors[0].message);
      } else {
        setImportStatus("success");
        setImportMessage("Import dokončen.");
      }
    } catch (err) {
      setImportStatus("error");
      setImportMessage(err instanceof Error ? err.message : "Neznámá chyba");
    }
  };

  const getSectionTypeColor = (type: ScrapedSection["type"]) => {
    const colors: Record<ScrapedSection["type"], string> = {
      hero: "bg-purple-500/20 text-purple-300 border-purple-500/30",
      header: "bg-slate-500/20 text-slate-300 border-slate-500/30",
      navigation: "bg-slate-500/20 text-slate-300 border-slate-500/30",
      text: "bg-blue-500/20 text-blue-300 border-blue-500/30",
      text_with_image: "bg-cyan-500/20 text-cyan-300 border-cyan-500/30",
      cards: "bg-green-500/20 text-green-300 border-green-500/30",
      cta: "bg-orange-500/20 text-orange-300 border-orange-500/30",
      testimonials: "bg-pink-500/20 text-pink-300 border-pink-500/30",
      faq: "bg-yellow-500/20 text-yellow-300 border-yellow-500/30",
      gallery: "bg-indigo-500/20 text-indigo-300 border-indigo-500/30",
      video: "bg-red-500/20 text-red-300 border-red-500/30",
      form: "bg-teal-500/20 text-teal-300 border-teal-500/30",
      footer: "bg-slate-500/20 text-slate-300 border-slate-500/30",
      unknown: "bg-gray-500/20 text-gray-300 border-gray-500/30",
    };
    return colors[type] || colors.unknown;
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-gray-900 via-gray-800 to-gray-900">
      {/* Header */}
      <header className="border-b border-gray-700/50 bg-gray-900/50 backdrop-blur-xl sticky top-0 z-50">
        <div className="max-w-7xl mx-auto px-6 py-4 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-blue-500 to-purple-600 flex items-center justify-center">
              <svg
                className="w-6 h-6 text-white"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z"
                />
              </svg>
            </div>
            <div>
              <h1 className="text-xl font-bold text-white">
                WP Content Migration
              </h1>
              <p className="text-xs text-gray-400">
                Scrape → Map → Import to ACF
              </p>
            </div>
          </div>
          <div className="flex items-center gap-4">
            <button
              onClick={() => setShowSettings(true)}
              className={`flex items-center gap-2 px-3 py-1.5 rounded-lg text-sm transition-colors ${wpConnected ? "bg-green-500/20 text-green-300 border border-green-500/30" : "bg-gray-800 text-gray-300 border border-gray-600"}`}
            >
              {wpConnected ? "Připojeno" : "Nastavení WP"}
            </button>
          </div>
        </div>

        {/* TABS */}
        <div className="max-w-7xl mx-auto px-6 mt-2">
          <div className="flex gap-6 border-b border-gray-700">
            <button
              onClick={() => setActiveTab("manual")}
              className={`pb-3 text-sm font-medium border-b-2 transition-colors ${activeTab === "manual" ? "border-blue-500 text-blue-400" : "border-transparent text-gray-400 hover:text-white"}`}
            >
              Manuální Import (Stránky)
            </button>
            <button
              onClick={() => setActiveTab("batch")}
              className={`pb-3 text-sm font-medium border-b-2 transition-colors ${activeTab === "batch" ? "border-purple-500 text-purple-400" : "border-transparent text-gray-400 hover:text-white"}`}
            >
              Hromadný Import (Blog / E-shop) 🚀
            </button>
          </div>
        </div>
      </header>

      {/* Settings Modal - SAME AS BEFORE */}
      {showSettings && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/50 backdrop-blur-sm p-4">
          <div className="bg-gray-900 border border-gray-700 rounded-2xl p-6 max-w-md w-full shadow-2xl">
            <h2 className="text-xl font-bold text-white mb-4">
              Nastavení WordPress
            </h2>
            <form onSubmit={saveSettings} className="space-y-4">
              <div>
                <label className="block text-sm text-gray-400 mb-1">
                  URL Webu
                </label>
                <input
                  type="url"
                  required
                  placeholder="https://mojeweb.cz"
                  value={wpSettings.url}
                  onChange={(e) =>
                    setWpSettings({ ...wpSettings, url: e.target.value })
                  }
                  className="w-full px-4 py-2 bg-gray-800 border border-gray-700 rounded-lg text-white focus:ring-2 focus:ring-blue-500 focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-sm text-gray-400 mb-1">
                  Uživatelské jméno
                </label>
                <input
                  type="text"
                  required
                  placeholder="admin"
                  value={wpSettings.username}
                  onChange={(e) =>
                    setWpSettings({ ...wpSettings, username: e.target.value })
                  }
                  className="w-full px-4 py-2 bg-gray-800 border border-gray-700 rounded-lg text-white focus:ring-2 focus:ring-blue-500 focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-sm text-gray-400 mb-1">
                  Application Password
                </label>
                <input
                  type="password"
                  required
                  placeholder="xxxx xxxx xxxx xxxx"
                  value={wpSettings.appPassword}
                  onChange={(e) =>
                    setWpSettings({
                      ...wpSettings,
                      appPassword: e.target.value,
                    })
                  }
                  className="w-full px-4 py-2 bg-gray-800 border border-gray-700 rounded-lg text-white focus:ring-2 focus:ring-blue-500 focus:outline-none"
                />
              </div>
              <div className="flex justify-end gap-3 mt-6">
                <button
                  type="button"
                  onClick={() => setShowSettings(false)}
                  className="px-4 py-2 text-gray-400 hover:text-white"
                >
                  Zrušit
                </button>
                <button
                  type="submit"
                  disabled={loadingWp}
                  className="px-6 py-2 bg-blue-600 hover:bg-blue-500 text-white rounded-lg font-medium transition-colors disabled:opacity-50"
                >
                  {loadingWp ? "Ověřuji..." : "Uložit a připojit"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <main className="max-w-7xl mx-auto px-6 py-8">
        {/* === TAB 1: MANUAL IMPORT === */}
        {activeTab === "manual" && (
          <>
            {/* Scrape Form */}
            <div className="bg-gray-800/50 rounded-2xl border border-gray-700/50 p-6 mb-8 backdrop-blur">
              {/* ... (Existing scrape form content) */}
              <h2 className="text-lg font-semibold text-white mb-4">
                1. Zadejte URL webu ke scrapování
              </h2>
              <div className="space-y-3 mb-4">
                {urls.map((url, index) => (
                  <div key={index} className="flex gap-2">
                    <input
                      type="url"
                      value={url}
                      onChange={(e) => updateUrl(index, e.target.value)}
                      placeholder={`https://example.com${index > 0 ? "/about" : ""}`}
                      className="flex-1 px-4 py-3 bg-gray-900/50 border border-gray-600 rounded-xl text-white placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
                    />
                    <div className="flex gap-2">
                      {urls.length > 1 && (
                        <button
                          onClick={() => removeUrl(index)}
                          className="px-3 py-3 bg-red-500/20 text-red-300 border border-red-500/30 rounded-xl hover:bg-red-500/30"
                        >
                          Delete
                        </button>
                      )}
                      {index === urls.length - 1 && (
                        <button
                          onClick={addUrl}
                          className="px-3 py-3 bg-green-500/20 text-green-300 border border-green-500/30 rounded-xl hover:bg-green-500/30"
                        >
                          Add
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>

              <button
                onClick={handleScrape}
                disabled={loading || !urls.some((url) => url.trim())}
                className="px-6 py-3 bg-gradient-to-r from-blue-500 to-purple-600 text-white font-semibold rounded-xl hover:from-blue-600 hover:to-purple-700 disabled:opacity-50 transition-all flex items-center gap-2"
              >
                {loading ? "Scrapuji..." : "Scrape"}
              </button>

              {error && (
                <div className="mt-4 p-4 bg-red-500/20 border border-red-500/30 rounded-xl text-red-300">
                  {error}
                </div>
              )}
            </div>

            {/* Results */}
            {result && (
              <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
                {/* Pages List */}
                <div className="bg-gray-800/50 rounded-2xl border border-gray-700/50 p-6 backdrop-blur">
                  <h2 className="text-lg font-semibold text-white mb-4">
                    2. Stránky ({result.pages.length})
                  </h2>
                  <div className="space-y-2">
                    {result.pages.map((page) => (
                      <button
                        key={page.slug}
                        onClick={() => setSelectedPage(page)}
                        className={`w-full text-left px-4 py-3 rounded-xl transition-all ${
                          selectedPage?.slug === page.slug
                            ? "bg-blue-500/20 border border-blue-500/30 text-blue-300"
                            : "bg-gray-700/30 border border-gray-600/30 text-gray-300 hover:bg-gray-700/50"
                        }`}
                      >
                        <div className="font-medium truncate">
                          {page.title || page.slug}
                        </div>
                        <div className="text-sm opacity-60">
                          {page.sections.length} sekcí • /{page.slug}
                        </div>
                      </button>
                    ))}
                  </div>
                </div>

                {/* Sections */}
                <div className="lg:col-span-2 bg-gray-800/50 rounded-2xl border border-gray-700/50 p-6 backdrop-blur">
                  <div className="flex items-center justify-between mb-4">
                    <h2 className="text-lg font-semibold text-white">
                      3. Detekované sekce
                    </h2>
                  </div>

                  {selectedPage && Array.isArray(selectedPage.sections) ? (
                    <div className="space-y-4">
                      {selectedPage.sections.map((section) => {
                        const mapping = getSectionMapping(
                          selectedPage.slug,
                          section,
                        );
                        return (
                          <div
                            key={section.id}
                            className="bg-gray-900/50 rounded-xl border border-gray-700/50 p-4"
                          >
                            <div className="flex flex-wrap items-center gap-3 mb-3">
                              <span className="text-gray-500 text-sm font-medium">
                                #{section.order}
                              </span>
                              <select
                                value={mapping.type}
                                onChange={(e) =>
                                  updateSectionType(
                                    selectedPage.slug,
                                    section.id,
                                    e.target.value as ScrapedSection["type"],
                                  )
                                }
                                className={`px-3 py-1.5 rounded-lg text-sm font-medium border appearance-none cursor-pointer ${getSectionTypeColor(mapping.type)} bg-transparent focus:outline-none`}
                              >
                                {SECTION_TYPES.map((type) => (
                                  <option
                                    key={type.value}
                                    value={type.value}
                                    className="bg-gray-800 text-white"
                                  >
                                    {type.label}
                                  </option>
                                ))}
                              </select>

                              {importStrategy === "blocks" && (
                                <>
                                  <span className="text-gray-500">→</span>
                                  <input
                                    type="text"
                                    value={mapping.blockName}
                                    onChange={(e) =>
                                      updateSectionBlockName(
                                        selectedPage.slug,
                                        section.id,
                                        e.target.value,
                                      )
                                    }
                                    className="px-3 py-1.5 bg-purple-500/10 text-purple-300 border border-purple-500/30 rounded-lg text-sm font-mono w-48"
                                    placeholder="acf/block-name"
                                  />
                                </>
                              )}
                            </div>

                            <div className="space-y-1 text-sm text-gray-400">
                              {section.content.title && (
                                <div className="text-white font-medium">
                                  {section.content.title}
                                </div>
                              )}
                              {section.content.text && (
                                <div className="line-clamp-2">
                                  {section.content.text.substring(0, 100)}...
                                </div>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="text-center text-gray-500 py-12">
                      Vyberte stránku
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Import / Export Section */}
            {result && (
              <div className="mt-8 bg-gray-800/50 rounded-2xl border border-gray-700/50 p-6 backdrop-blur">
                <div className="flex border-b border-gray-700 mb-6">
                  <button
                    onClick={() => setImportMode("direct")}
                    className={`px-6 py-3 font-medium text-sm transition-colors border-b-2 ${importMode === "direct" ? "border-blue-500 text-blue-400" : "border-transparent text-gray-400 hover:text-white"}`}
                  >
                    Direct Import to WP
                  </button>
                  <button
                    onClick={() => setImportMode("json")}
                    className={`px-6 py-3 font-medium text-sm transition-colors border-b-2 ${importMode === "json" ? "border-blue-500 text-blue-400" : "border-transparent text-gray-400 hover:text-white"}`}
                  >
                    JSON Export
                  </button>
                </div>

                {importMode === "direct" ? (
                  <div className="space-y-6">
                    {!wpConnected ? (
                      <div className="text-center py-8">
                        <button
                          onClick={() => setShowSettings(true)}
                          className="px-6 py-2 bg-blue-600 hover:bg-blue-500 text-white rounded-lg"
                        >
                          Nastavit připojení
                        </button>
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
                        <div className="space-y-4">
                          <div>
                            <label className="block text-sm text-gray-400 mb-1">
                              Cílová stránka
                            </label>
                            <select
                              value={targetPageId}
                              onChange={(e) =>
                                setTargetPageId(
                                  e.target.value === "new"
                                    ? "new"
                                    : Number(e.target.value),
                                )
                              }
                              className="w-full px-4 py-2 bg-gray-900 border border-gray-700 rounded-lg text-white"
                            >
                              <option value="new">
                                + Vytvořit novou stránku
                              </option>
                              {wpPages.map((p) => (
                                <option key={p.id} value={p.id}>
                                  {p.title.rendered} (ID: {p.id})
                                </option>
                              ))}
                            </select>
                          </div>

                          <div>
                            <label className="block text-sm text-gray-400 mb-1">
                              Strategie Importu
                            </label>
                            <div className="grid grid-cols-2 gap-4">
                              <button
                                onClick={() => setImportStrategy("blocks")}
                                className={`px-4 py-3 rounded-lg border text-left ${importStrategy === "blocks" ? "bg-purple-500/20 border-purple-500 text-white" : "bg-gray-900 border-gray-700 text-gray-400"}`}
                              >
                                <div className="font-semibold mb-1">
                                  Gutenberg Blocks
                                </div>
                                <div className="text-xs opacity-70">
                                  Data jako ACF bloky v obsahu
                                </div>
                              </button>
                              <button
                                onClick={() => setImportStrategy("meta")}
                                className={`px-4 py-3 rounded-lg border text-left ${importStrategy === "meta" ? "bg-green-500/20 border-green-500 text-white" : "bg-gray-900 border-gray-700 text-gray-400"}`}
                              >
                                <div className="font-semibold mb-1">
                                  ACF Fields (Meta)
                                </div>
                                <div className="text-xs opacity-70">
                                  Data přímo do ACF polí
                                </div>
                              </button>
                            </div>
                            <label className="flex items-center gap-2 p-3 mt-2 rounded-lg border border-gray-700 bg-gray-800/50 cursor-pointer hover:bg-gray-700/50 transition-colors">
                              <input
                                type="radio"
                                name="strategy"
                                value="assistant"
                                checked={importStrategy === "assistant"}
                                onChange={() => setImportStrategy("assistant")}
                                className="text-blue-500 focus:ring-blue-500"
                              />
                              <div>
                                <div className="font-medium text-white">
                                  Jen data pro Asistenta
                                </div>
                                <div className="text-xs text-gray-400">
                                  Nemění obsah stránky
                                </div>
                              </div>
                            </label>
                          </div>
                        </div>

                        <div className="flex flex-col justify-end">
                          <button
                            onClick={handleDirectImport}
                            disabled={importStatus === "importing"}
                            className="w-full py-4 bg-gradient-to-r from-green-600 to-teal-600 text-white font-bold text-lg rounded-xl hover:shadow-lg hover:from-green-500 hover:to-teal-500 transition-all disabled:opacity-50"
                          >
                            {importStatus === "importing"
                              ? "Odesílám data..."
                              : "Odeslat do WordPressu"}
                          </button>

                          {importStatus === "success" && (
                            <div className="mt-4 p-4 bg-green-500/20 text-green-300 border border-green-500/30 rounded-xl">
                              ✅ {importMessage}
                            </div>
                          )}
                          {importStatus === "error" && (
                            <div className="mt-4 p-4 bg-red-500/20 text-red-300 border border-red-500/30 rounded-xl">
                              ❌ {importMessage}
                            </div>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                ) : (
                  // JSON Export UI
                  <div className="space-y-4">
                    <div className="flex gap-3">
                      <button
                        onClick={handleExport}
                        className="px-4 py-2 bg-gray-700 hover:bg-gray-600 rounded-lg text-white"
                      >
                        Generovat JSON
                      </button>
                      {exportData && (
                        <button
                          onClick={handleDownload}
                          className="px-4 py-2 bg-gray-700 hover:bg-gray-600 rounded-lg text-white"
                        >
                          Stáhnout
                        </button>
                      )}
                    </div>
                    {exportData && (
                      <pre className="bg-gray-900 p-4 rounded-xl overflow-auto max-h-96 text-xs text-gray-400">
                        {exportData}
                      </pre>
                    )}
                  </div>
                )}
              </div>
            )}
          </>
        )}

        {/* === TAB 2: BATCH IMPORT === */}
        {activeTab === "batch" && (
          <div className="space-y-8 animate-in fade-in slide-in-from-bottom-2 duration-300">
            {/* 1. Scanner */}
            <div className="bg-gray-800/50 rounded-2xl border border-gray-700/50 p-6 backdrop-blur">
              <h2 className="text-lg font-semibold text-white mb-4">
                1. Najít stránky na webu
              </h2>

              {/* Mode selector */}
              <div className="flex gap-3 mb-4">
                <button
                  onClick={() => setCrawlMode("links")}
                  className={`px-4 py-2 rounded-lg text-sm font-medium transition-all ${
                    crawlMode === "links"
                      ? "bg-purple-500/20 border border-purple-500 text-purple-300"
                      : "bg-gray-900 border border-gray-700 text-gray-400 hover:border-gray-600"
                  }`}
                >
                  Odkazy na stránce
                </button>
                <button
                  onClick={() => setCrawlMode("fullsite")}
                  className={`px-4 py-2 rounded-lg text-sm font-medium transition-all ${
                    crawlMode === "fullsite"
                      ? "bg-green-500/20 border border-green-500 text-green-300"
                      : "bg-gray-900 border border-gray-700 text-gray-400 hover:border-gray-600"
                  }`}
                >
                  🌐 Celý web (Full Crawl)
                </button>
              </div>

              <div className="flex gap-3">
                <input
                  type="url"
                  value={scanUrl}
                  onChange={(e) => setScanUrl(e.target.value)}
                  placeholder={crawlMode === "links" ? "https://example.com/blog/" : "https://example.com"}
                  className="flex-1 px-4 py-3 bg-gray-900/50 border border-gray-600 rounded-xl text-white placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-purple-500"
                />
                {crawlMode === "fullsite" && (
                  <div className="flex items-center gap-2">
                    <label className="text-sm text-gray-400">Max:</label>
                    <input
                      type="number"
                      value={crawlMaxPages}
                      onChange={(e) => setCrawlMaxPages(Number(e.target.value))}
                      min={10}
                      max={200}
                      className="w-20 px-3 py-3 bg-gray-900/50 border border-gray-600 rounded-xl text-white focus:outline-none focus:ring-2 focus:ring-green-500"
                    />
                  </div>
                )}
                <button
                  onClick={crawlMode === "links" ? handleScan : handleFullCrawl}
                  disabled={scanning || crawling || !scanUrl}
                  className={`px-6 py-3 font-semibold rounded-xl disabled:opacity-50 ${
                    crawlMode === "fullsite"
                      ? "bg-green-600 hover:bg-green-500 text-white"
                      : "bg-purple-600 hover:bg-purple-500 text-white"
                  }`}
                >
                  {scanning || crawling
                    ? crawlMode === "fullsite" ? "Procházím web..." : "Skenuji..."
                    : crawlMode === "fullsite" ? "Procházet celý web" : "Skenovat"}
                </button>
              </div>

              {crawlMode === "fullsite" && (
                <p className="mt-3 text-sm text-gray-500">
                  Projde celý web a najde všechny stránky (max {crawlMaxPages}). Ideální pro kompletní migraci obsahu.
                </p>
              )}
            </div>

            {/* 2. Results & Selection */}
            {scannedLinks.length > 0 && (
              <div className="bg-gray-800/50 rounded-2xl border border-gray-700/50 p-6 backdrop-blur">
                <div className="flex items-center justify-between mb-4">
                  <h2 className="text-lg font-semibold text-white">
                    2. Vyberte články k importu ({selectedLinkUrls.size} /{" "}
                    {scannedLinks.length})
                  </h2>
                  <button
                    onClick={selectAllLinks}
                    className="text-sm text-purple-300 hover:text-white"
                  >
                    {selectedLinkUrls.size === scannedLinks.length
                      ? "Zrušit výběr"
                      : "Vybrat vše"}
                  </button>
                </div>

                <div className="max-h-96 overflow-y-auto space-y-2 border border-gray-700 rounded-xl p-2 bg-gray-900/30">
                  {scannedLinks.map((link) => (
                    <label
                      key={link.url}
                      className="flex items-center gap-3 p-3 hover:bg-gray-700/50 rounded-lg cursor-pointer transition-colors block"
                    >
                      <input
                        type="checkbox"
                        checked={selectedLinkUrls.has(link.url)}
                        onChange={() => toggleLinkSelection(link.url)}
                        className="w-5 h-5 rounded border-gray-600 bg-gray-800 text-purple-600 focus:ring-purple-500"
                      />
                      <div className="flex-1 min-w-0">
                        <div className="font-medium text-white truncate">
                          {link.title}
                        </div>
                        <div className="text-xs text-gray-500 truncate">
                          {link.url}
                        </div>
                      </div>
                      <a
                        href={link.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={(e) => e.stopPropagation()}
                        className="text-gray-500 hover:text-white"
                      >
                        ↗
                      </a>
                    </label>
                  ))}
                </div>
              </div>
            )}

            {/* 3. Action */}
            {selectedLinkUrls.size > 0 && (
              <div className="bg-gray-800/50 rounded-2xl border border-gray-700/50 p-6 backdrop-blur">
                <h2 className="text-lg font-semibold text-white mb-4">
                  3. Nastavení Importu
                </h2>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-6 mb-6">
                  {/* Strategy Selector */}
                  <div>
                    <label className="block text-sm text-gray-400 mb-2">
                      Typ importu
                    </label>
                    <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                      <button
                        onClick={() => setBatchImportStrategy("article")}
                        className={`p-3 rounded-lg border text-left transition-all ${
                          batchImportStrategy === "article"
                            ? "bg-green-500/20 border-green-500 text-white"
                            : "bg-gray-900 border-gray-700 text-gray-400 hover:border-gray-600"
                        }`}
                      >
                        <div className="font-semibold text-sm">Články (Doporučeno)</div>
                        <div className="text-xs opacity-60">
                          Plný obsah + obrázky + kategorie
                        </div>
                      </button>
                      <button
                        onClick={() => setBatchImportStrategy("html")}
                        className={`p-3 rounded-lg border text-left transition-all ${
                          batchImportStrategy === "html"
                            ? "bg-blue-500/20 border-blue-500 text-white"
                            : "bg-gray-900 border-gray-700 text-gray-400 hover:border-gray-600"
                        }`}
                      >
                        <div className="font-semibold text-sm">
                          HTML (Gutenberg)
                        </div>
                        <div className="text-xs opacity-60">
                          Standardní Gutenberg bloky
                        </div>
                      </button>
                      <button
                        onClick={() => setBatchImportStrategy("blocks")}
                        className={`p-3 rounded-lg border text-left transition-all ${
                          batchImportStrategy === "blocks"
                            ? "bg-purple-500/20 border-purple-500 text-white"
                            : "bg-gray-900 border-gray-700 text-gray-400 hover:border-gray-600"
                        }`}
                      >
                        <div className="font-semibold text-sm">ACF Blocks</div>
                        <div className="text-xs opacity-60">
                          Vyžaduje ACF plugin
                        </div>
                      </button>
                      <button
                        onClick={() => setBatchImportStrategy("acf_meta")}
                        className={`p-3 rounded-lg border text-left transition-all ${
                          batchImportStrategy === "acf_meta"
                            ? "bg-orange-500/20 border-orange-500 text-white"
                            : "bg-gray-900 border-gray-700 text-gray-400 hover:border-gray-600"
                        }`}
                      >
                        <div className="font-semibold text-sm">ACF Meta Pole</div>
                        <div className="text-xs opacity-60">
                          Import do ACF polí CPT
                        </div>
                      </button>
                    </div>
                  </div>

                  {/* Post Type Selector */}
                  <div>
                    <label className="block text-sm text-gray-400 mb-2">
                      Typ obsahu (Post Type)
                    </label>
                    {wpPostTypes.length > 0 ? (
                      <select
                        value={batchPostType}
                        onChange={(e) => setBatchPostType(e.target.value)}
                        className="w-full px-4 py-3 bg-gray-900 border border-gray-700 rounded-lg text-white focus:ring-2 focus:ring-purple-500 focus:outline-none"
                      >
                        {wpPostTypes.map((pt) => (
                          <option key={pt.slug} value={pt.slug}>
                            {pt.name} ({pt.slug})
                          </option>
                        ))}
                      </select>
                    ) : (
                      <div className="grid grid-cols-2 gap-3">
                        <button
                          onClick={() => setBatchPostType("post")}
                          className={`p-3 rounded-lg border text-center transition-all ${
                            batchPostType === "post"
                              ? "bg-purple-500/20 border-purple-500 text-white"
                              : "bg-gray-900 border-gray-700 text-gray-400 hover:border-gray-600"
                          }`}
                        >
                          Článek (Post)
                        </button>
                        <button
                          onClick={() => setBatchPostType("page")}
                          className={`p-3 rounded-lg border text-center transition-all ${
                            batchPostType === "page"
                              ? "bg-purple-500/20 border-purple-500 text-white"
                              : "bg-gray-900 border-gray-700 text-gray-400 hover:border-gray-600"
                          }`}
                        >
                          Stránka (Page)
                        </button>
                      </div>
                    )}
                  </div>
                </div>

                {/* ACF Field Mapping for acf_meta strategy */}
                {batchImportStrategy === "acf_meta" && wpAcfFields.length > 0 && (
                  <div className="bg-gray-800/50 rounded-2xl border border-gray-700/50 p-6 backdrop-blur mt-6">
                    <h3 className="text-md font-semibold text-white mb-4">
                      ACF Pole pro import
                    </h3>
                    <div className="space-y-3">
                      <div>
                        <label className="block text-sm text-gray-400 mb-2">
                          Vyberte ACF Field Group
                        </label>
                        <select
                          value={selectedAcfGroup}
                          onChange={(e) => setSelectedAcfGroup(e.target.value)}
                          className="w-full px-4 py-2 bg-gray-900 border border-gray-700 rounded-lg text-white"
                        >
                          <option value="">-- Vyberte skupinu polí --</option>
                          {wpAcfFields.map((group) => (
                            <option key={group.key} value={group.key}>
                              {group.title}
                            </option>
                          ))}
                        </select>
                      </div>
                      {selectedAcfGroup && (
                        <div className="p-3 bg-gray-900/50 rounded-lg border border-gray-700">
                          <p className="text-sm text-gray-400 mb-2">Dostupná pole:</p>
                          <div className="flex flex-wrap gap-2">
                            {wpAcfFields
                              .find((g) => g.key === selectedAcfGroup)
                              ?.fields.map((field) => (
                                <span
                                  key={field.key}
                                  className="px-2 py-1 bg-purple-500/20 text-purple-300 text-xs rounded border border-purple-500/30"
                                >
                                  {field.label} <code className="text-purple-400">({field.name})</code>
                                </span>
                              ))}
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                )}
                <div className="bg-gray-800/50 rounded-2xl border border-gray-700/50 p-6 backdrop-blur">
                  <h2 className="text-lg font-semibold text-white mb-4">
                    4. Akce
                  </h2>

                  {!wpConnected ? (
                    <div className="text-gray-400 mb-4">
                      Pro import se prosím připojte k WP v hlavičce.
                    </div>
                  ) : (
                    <div className="space-y-4">
                      {/* Import Mode Selector */}
                      <div className="flex gap-3 mb-4">
                        <button
                          onClick={() => setSaveToLibrary(false)}
                          className={`flex-1 p-4 rounded-xl border text-left transition-all ${
                            !saveToLibrary
                              ? "bg-purple-500/20 border-purple-500 text-white"
                              : "bg-gray-900 border-gray-700 text-gray-400 hover:border-gray-600"
                          }`}
                        >
                          <div className="font-semibold mb-1">📥 Přímý Import</div>
                          <div className="text-xs opacity-60">
                            Vytvoří příspěvky/stránky přímo ve WP
                          </div>
                        </button>
                        <button
                          onClick={() => setSaveToLibrary(true)}
                          className={`flex-1 p-4 rounded-xl border text-left transition-all ${
                            saveToLibrary
                              ? "bg-green-500/20 border-green-500 text-white"
                              : "bg-gray-900 border-gray-700 text-gray-400 hover:border-gray-600"
                          }`}
                        >
                          <div className="font-semibold mb-1">📚 Content Library</div>
                          <div className="text-xs opacity-60">
                            Uloží do knihovny pro asistenta (✨)
                          </div>
                        </button>
                      </div>

                      {/* Direct Import Options */}
                      {!saveToLibrary && (
                        <div className="flex items-center gap-4 p-4 bg-gray-900/50 rounded-xl border border-gray-700">
                          <div className="flex-1">
                            <label className="text-sm text-gray-400 block mb-1">
                              Typ obsahu (Post Type)
                            </label>
                            <select
                              value={batchPostType}
                              onChange={(e) => setBatchPostType(e.target.value)}
                              className="w-full bg-gray-800 border border-gray-600 text-white rounded-lg px-3 py-1.5"
                            >
                              {wpPostTypes.length > 0 ? (
                                wpPostTypes.map((pt) => (
                                  <option key={pt.slug} value={pt.slug}>
                                    {pt.name}
                                  </option>
                                ))
                              ) : (
                                <>
                                  <option value="post">Článek (Post)</option>
                                  <option value="page">Stránka (Page)</option>
                                </>
                              )}
                            </select>
                          </div>
                          <div className="text-sm text-gray-400 border-l border-gray-700 pl-4">
                            Bude automaticky nastaven <b>Featured Image</b> z{" "}
                            <code>og:image</code>.
                          </div>
                        </div>
                      )}

                      {/* Content Library Info */}
                      {saveToLibrary && (
                        <div className="p-4 bg-green-500/10 rounded-xl border border-green-500/30">
                          <p className="text-sm text-green-300">
                            <strong>📚 Content Library</strong> uloží všechny naskrápované stránky do centrální knihovny.
                            V editoru WP pak můžete kliknout na ikonku ✨ v ACF polích a vybrat si text z libovolné stránky.
                          </p>
                        </div>
                      )}

                      {/* Action Button */}
                      <button
                        onClick={saveToLibrary ? handleSaveToLibrary : runBatchImport}
                        disabled={isBatchRunning}
                        className={`w-full py-4 font-bold text-lg rounded-xl hover:shadow-lg transition-all disabled:opacity-50 ${
                          saveToLibrary
                            ? "bg-gradient-to-r from-green-600 to-teal-600 hover:from-green-500 hover:to-teal-500 text-white"
                            : "bg-gradient-to-r from-purple-600 to-pink-600 hover:from-purple-500 hover:to-pink-500 text-white"
                        }`}
                      >
                        {isBatchRunning
                          ? "Pracuji..."
                          : saveToLibrary
                            ? `📚 Uložit ${selectedLinkUrls.size} stránek do Content Library`
                            : `📥 Naimportovat ${selectedLinkUrls.size} položek`}
                      </button>

                      {/* Progress for batch import */}
                      {batchProgress && !saveToLibrary && (
                        <div className="mt-4 p-4 bg-gray-900 rounded-xl border border-gray-700 font-mono text-xs max-h-60 overflow-y-auto">
                          <div className="flex justify-between text-white font-bold mb-2 sticky top-0 bg-gray-900 pb-2 border-b border-gray-800">
                            <span>
                              Progress: {batchProgress.done} /{" "}
                              {batchProgress.total}
                            </span>
                            <span>
                              {Math.round(
                                (batchProgress.done / batchProgress.total) *
                                  100,
                              )}
                              %
                            </span>
                          </div>
                          <div className="space-y-1">
                            {batchProgress.logs.map((log, i) => (
                              <div key={i} className="text-gray-400">
                                {log}
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      {/* Progress for library save */}
                      {libraryProgress && saveToLibrary && (
                        <div className="mt-4 p-4 bg-gray-900 rounded-xl border border-green-700/50 font-mono text-xs max-h-60 overflow-y-auto">
                          <div className="flex justify-between text-green-300 font-bold mb-2 sticky top-0 bg-gray-900 pb-2 border-b border-gray-800">
                            <span>
                              Progress: {libraryProgress.done} /{" "}
                              {libraryProgress.total}
                            </span>
                            <span>
                              {Math.round(
                                (libraryProgress.done / libraryProgress.total) *
                                  100,
                              )}
                              %
                            </span>
                          </div>
                          <div className="space-y-1">
                            {libraryProgress.logs.map((log, i) => (
                              <div key={i} className="text-gray-400">
                                {log}
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </main>

      {/* Footer */}
      <footer className="border-t border-gray-700/50 mt-16 py-8 text-center text-gray-500 text-sm">
        WP Content Migration Tool
      </footer>
    </div>
  );
}
