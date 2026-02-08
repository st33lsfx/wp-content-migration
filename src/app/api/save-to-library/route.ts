import { NextResponse } from "next/server";
import { createACFExport } from "@/lib/acf-mapper";
import { ScrapedPage } from "@/lib/scraper";

// Save scraped pages to WP Content Library
export async function POST(req: Request) {
  try {
    let body;
    try {
      body = await req.json();
    } catch (parseError) {
      console.error("[SaveToLibrary] JSON parse error:", parseError);
      return NextResponse.json(
        { error: "Invalid JSON in request body" },
        { status: 400 }
      );
    }

    const { pages, wpUrl, auth } = body || {};

    // Defensive checks
    if (!Array.isArray(pages) || pages.length === 0) {
      console.error("[SaveToLibrary] No pages provided or pages is not an array:", typeof pages);
      return NextResponse.json(
        { error: "No pages to save (pages must be a non-empty array)" },
        { status: 400 }
      );
    }

    if (!wpUrl || typeof wpUrl !== 'string') {
      console.error("[SaveToLibrary] Missing or invalid wpUrl:", wpUrl);
      return NextResponse.json(
        { error: "WordPress URL is required" },
        { status: 400 }
      );
    }

    if (!auth || !auth.username || !auth.password) {
      console.error("[SaveToLibrary] Missing auth credentials");
      return NextResponse.json(
        { error: "WordPress authentication (username and password) required" },
        { status: 400 }
      );
    }

    console.log(`[SaveToLibrary] Processing ${pages.length} pages for ${wpUrl}`);

    // Convert pages to ACF export format
    let exportData;
    try {
      exportData = createACFExport(pages as ScrapedPage[]);
    } catch (exportError) {
      console.error("[SaveToLibrary] Error creating ACF export:", exportError);
      return NextResponse.json(
        { error: `Failed to create export data: ${exportError instanceof Error ? exportError.message : 'Unknown error'}` },
        { status: 500 }
      );
    }

    console.log(`[SaveToLibrary] Created export with ${exportData.pages?.length || 0} pages`);

    // Send to WP Content Library endpoint (POST na /content-library/save kvůli 405)
    // PHP expects: { pages: [...], sourceUrl: '...' }
    const cleanUrl = wpUrl.replace(/\/$/, '');
    const endpoint = `${cleanUrl}/wp-json/wpcm/v1/content-library/save`;

    console.log(`[SaveToLibrary] Sending to: ${endpoint}`);

    const wpResponse = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization:
          "Basic " +
          Buffer.from(`${auth.username}:${auth.password}`).toString("base64"),
      },
      body: JSON.stringify({
        pages: exportData.pages || [],
        sourceUrl: pages[0]?.url || '',
        exportedAt: exportData.exportedAt,
      }),
    });

    console.log(`[SaveToLibrary] WP Response status: ${wpResponse.status}`);

    if (!wpResponse.ok) {
      const errorText = await wpResponse.text();
      console.error(`[SaveToLibrary] WP Error (${wpResponse.status}):`, errorText);
      const hint =
        wpResponse.status === 405
          ? " Zkontrolujte: 1) Nastavení > Trvalé odkazy – nepoužívejte „Prosté“. 2) REST route wpcm/v1/content-library musí povolovat POST."
          : "";
      return NextResponse.json(
        {
          error: `WordPress error (${wpResponse.status}): ${errorText.substring(0, 500)}${hint}`,
          status: wpResponse.status,
        },
        { status: wpResponse.status }
      );
    }

    let result;
    try {
      result = await wpResponse.json();
    } catch (jsonError) {
      const text = await wpResponse.text();
      console.error("[SaveToLibrary] Failed to parse WP response as JSON:", text.substring(0, 200));
      result = { raw: text.substring(0, 200) };
    }

    return NextResponse.json({
      success: true,
      message: `Saved ${pages.length} pages to Content Library`,
      pagesCount: pages.length,
      wpResponse: result,
    });
  } catch (error) {
    console.error("[SaveToLibrary] Unexpected error:", error);
    return NextResponse.json(
      {
        error: error instanceof Error ? error.message : "Internal Server Error",
        details: error instanceof Error ? error.stack : undefined,
      },
      { status: 500 }
    );
  }
}
