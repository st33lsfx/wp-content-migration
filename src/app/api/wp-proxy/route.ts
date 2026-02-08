import { NextRequest, NextResponse } from "next/server";

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const { url, endpoint, method, auth, data } = body;

    if (!url || !endpoint || !method || !auth) {
      return NextResponse.json(
        { error: "Missing required parameters" },
        { status: 400 },
      );
    }

    // Clean URL
    const baseUrl = url.replace(/\/$/, "");
    const apiUrl = `${baseUrl}/wp-json${endpoint}`;

    console.log(`[WP Proxy] ${method} ${apiUrl}`);
    if (data) {
      console.log(`[WP Proxy] Payload: ${JSON.stringify(data).length} bytes`);
      if (data.pages && data.pages.length > 0) {
        console.log(
          `[WP Proxy] Pages: ${data.pages.length}, First Page Blocks: ${data.pages[0].blocks?.length}`,
        );
      }
    }

    // Auth header
    const token = Buffer.from(`${auth.username}:${auth.password}`).toString(
      "base64",
    );

    const response = await fetch(apiUrl, {
      method,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Basic ${token}`,
      },
      body: method !== "GET" ? JSON.stringify(data) : undefined,
    });

    const contentType = response.headers.get("content-type");
    let responseData;

    if (contentType && contentType.includes("application/json")) {
      responseData = await response.json();
    } else {
      responseData = await response.text();
    }

    if (!response.ok) {
      console.error("[WP Proxy] Error from WP:", responseData);
      return NextResponse.json(
        {
          error: "WP Error",
          details: responseData,
          status: response.status,
        },
        { status: response.status },
      );
    }

    return NextResponse.json(responseData);
  } catch (error) {
    console.error("[WP Proxy] Internal Error:", error);
    return NextResponse.json(
      {
        error: "Internal Server Error",
        details: error instanceof Error ? error.message : String(error),
      },
      { status: 500 },
    );
  }
}
