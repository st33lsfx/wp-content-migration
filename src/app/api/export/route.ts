import { NextRequest, NextResponse } from "next/server";
import { createACFExport, defaultBlockMappings } from "@/lib/acf-mapper";
import { ScrapedPage } from "@/lib/scraper";

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const { pages, customMappings } = body as {
      pages: ScrapedPage[];
      customMappings?: Record<
        string,
        Record<
          string,
          { blockName?: string; fieldMap?: Record<string, string> }
        >
      >;
    };

    if (!pages || !Array.isArray(pages) || pages.length === 0) {
      return NextResponse.json(
        { error: "Nebyla poskytnuta žádná data stránek" },
        { status: 400 },
      );
    }

    // Vytvoř ACF export
    const exportData = createACFExport(pages, customMappings);

    return NextResponse.json({
      success: true,
      data: exportData,
    });
  } catch (error) {
    console.error("Export error:", error);

    return NextResponse.json(
      {
        error: "Chyba při exportu",
        details: error instanceof Error ? error.message : "Neznámá chyba",
      },
      { status: 500 },
    );
  }
}

export async function GET() {
  return NextResponse.json({
    message: "ACF Export API",
    version: "1.0",
    availableBlockTypes: Object.entries(defaultBlockMappings).map(
      ([type, mapping]) => ({
        type,
        blockName: mapping.blockName,
        label: mapping.label,
        fields: Object.values(mapping.fieldMap),
      }),
    ),
  });
}
