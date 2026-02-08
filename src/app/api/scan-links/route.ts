import { NextResponse } from "next/server";
import { scanPageLinks } from "@/lib/scraper";

export async function POST(req: Request) {
  try {
    const { url } = await req.json();

    if (!url) {
      return NextResponse.json({ error: "URL is required" }, { status: 400 });
    }

    const links = await scanPageLinks(url);

    return NextResponse.json({
      links,
      count: links.length,
    });
  } catch (error) {
    console.error("Link scan error:", error);
    return NextResponse.json(
      {
        error: error instanceof Error ? error.message : "Internal Server Error",
      },
      { status: 500 },
    );
  }
}
