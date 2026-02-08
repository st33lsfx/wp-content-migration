import { ScrapedSection, ScrapedPage } from "./scraper";

// ACF Block definice
export interface ACFBlockMapping {
  blockName: string; // např. 'acf/hero-section'
  label: string; // Lidsky čitelný název
  fieldMap: Record<string, string>; // section field -> ACF field
}

// Výchozí mapování typů sekcí na ACF bloky
export const defaultBlockMappings: Record<
  ScrapedSection["type"],
  ACFBlockMapping
> = {
  hero: {
    blockName: "acf/hero-section",
    label: "Hero sekce",
    fieldMap: {
      title: "hero_title",
      subtitle: "hero_subtitle",
      text: "hero_description",
      image: "hero_background",
      "links[0].text": "button_text",
      "links[0].href": "button_url",
    },
  },
  header: {
    blockName: "acf/header",
    label: "Header",
    fieldMap: {
      title: "site_title",
      image: "logo",
      links: "nav_links",
    },
  },
  navigation: {
    blockName: "acf/navigation",
    label: "Navigace",
    fieldMap: {
      links: "menu_items",
    },
  },
  text: {
    blockName: "acf/text-block",
    label: "Textový blok",
    fieldMap: {
      title: "heading",
      text: "content",
      html: "content_html",
    },
  },
  text_with_image: {
    blockName: "acf/text-image",
    label: "Text s obrázkem",
    fieldMap: {
      title: "section_title",
      text: "section_content",
      html: "section_html",
      image: "section_image",
    },
  },
  cards: {
    blockName: "acf/cards-grid",
    label: "Karty / Služby",
    fieldMap: {
      title: "section_title",
      items: "cards", // Repeater field
    },
  },
  cta: {
    blockName: "acf/cta-section",
    label: "Call to Action",
    fieldMap: {
      title: "cta_title",
      text: "cta_text",
      "links[0].text": "button_text",
      "links[0].href": "button_url",
      image: "background_image",
    },
  },
  testimonials: {
    blockName: "acf/testimonials",
    label: "Reference / Testimonials",
    fieldMap: {
      title: "section_title",
      items: "testimonials", // Repeater field
    },
  },
  faq: {
    blockName: "acf/faq",
    label: "FAQ / Accordion",
    fieldMap: {
      title: "section_title",
      items: "faq_items", // Repeater field
    },
  },
  gallery: {
    blockName: "acf/gallery",
    label: "Galerie",
    fieldMap: {
      title: "gallery_title",
      images: "gallery_images", // Gallery field
    },
  },
  video: {
    blockName: "acf/video",
    label: "Video",
    fieldMap: {
      title: "video_title",
      video: "video_url",
      text: "video_description",
    },
  },
  form: {
    blockName: "acf/form",
    label: "Formulář",
    fieldMap: {
      title: "form_title",
      text: "form_description",
      form: "form_data",
    },
  },
  footer: {
    blockName: "acf/footer",
    label: "Footer",
    fieldMap: {
      text: "footer_text",
      links: "footer_links",
      html: "footer_content",
    },
  },
  unknown: {
    blockName: "acf/content-block",
    label: "Obecný obsah",
    fieldMap: {
      title: "block_title",
      html: "block_content",
    },
  },
};

// Přístup k nested hodnotám pomocí tečkové notace
function getNestedValue(obj: Record<string, unknown>, path: string): unknown {
  return path.split(".").reduce((current: unknown, key) => {
    if (current === null || current === undefined) return undefined;

    // Podpora pro array indexy: links[0]
    const arrayMatch = key.match(/^(\w+)\[(\d+)\]$/);
    if (arrayMatch) {
      const [, arrayKey, index] = arrayMatch;
      const arr = (current as Record<string, unknown>)[arrayKey];
      return Array.isArray(arr) ? arr[parseInt(index, 10)] : undefined;
    }

    return (current as Record<string, unknown>)[key];
  }, obj);
}

// Převod scraped sekce na ACF block data
export function sectionToACFBlock(
  section: ScrapedSection,
  customMapping?: Partial<ACFBlockMapping>,
): {
  blockName: string;
  attrs: Record<string, unknown>;
} {
  const defaultMapping = defaultBlockMappings[section.type];
  const mapping = {
    ...defaultMapping,
    ...customMapping,
    fieldMap: { ...defaultMapping.fieldMap, ...customMapping?.fieldMap },
  };

  const attrs: Record<string, unknown> = {
    name: mapping.blockName,
    data: {},
  };

  // Mapuj pole
  for (const [sourceField, targetField] of Object.entries(mapping.fieldMap)) {
    const value = getNestedValue(
      section.content as Record<string, unknown>,
      sourceField,
    );
    if (value !== undefined) {
      (attrs.data as Record<string, unknown>)[targetField] = value;
    }
  }

  return {
    blockName: mapping.blockName,
    attrs,
  };
}

// Převod celé stránky na Gutenberg block content (pro WP REST API)
export function pageToGutenbergContent(
  page: ScrapedPage,
  customMappings?: Record<string, Partial<ACFBlockMapping>>,
): string {
  const blocks: string[] = [];

  for (const section of page.sections) {
    const customMapping = customMappings?.[section.id];
    const block = sectionToACFBlock(section, customMapping);

    // Gutenberg block format
    const blockJson = JSON.stringify(block.attrs);
    blocks.push(
      `<!-- wp:${block.blockName.replace("acf/", "acf/")} ${blockJson} /-->`,
    );
  }

  return blocks.join("\n\n");
}

// Export jako JSON pro WP plugin import
export interface ACFExportData {
  version: "1.0";
  exportedAt: string;
  pages: Array<{
    slug: string;
    title: string;
    metaDescription?: string;
    ogImage?: string;
    pageType: "article" | "landing" | "unknown";
    // Target page ID for importing to existing pages (0 = create new)
    targetPageId?: number;
    // For articles - direct content
    articleContent?: {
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
    };
    // For landing pages - ACF blocks
    blocks: Array<{
      blockName: string;
      order: number;
      originalType: ScrapedSection["type"];
      acfData: Record<string, unknown>;
    }>;
  }>;
}

// Extended type for pages with targetPageId (added by frontend)
type ScrapedPageWithTarget = ScrapedPage & { targetPageId?: number };

export function createACFExport(
  pages: ScrapedPageWithTarget[],
  customMappings?: Record<string, Record<string, Partial<ACFBlockMapping>>>,
): ACFExportData {
  // Defensive: ensure pages is an array
  const safePages = Array.isArray(pages) ? pages : [];

  return {
    version: "1.0",
    exportedAt: new Date().toISOString(),
    pages: safePages.map((page) => {
      // Defensive: ensure sections is an array
      const safeSections = Array.isArray(page.sections) ? page.sections : [];

      return {
        slug: page.slug || '',
        title: page.title || '',
        metaDescription: page.metaDescription,
        ogImage: page.ogImage,
        pageType: page.pageType || "unknown",
        // Pass through targetPageId for importing to existing pages
        targetPageId: page.targetPageId,
        // Include article content if available
        articleContent: page.articleContent
          ? {
              html: page.articleContent.html || '',
              text: page.articleContent.text || '',
              images: Array.isArray(page.articleContent.images) ? page.articleContent.images : [],
              author: page.articleContent.author,
              publishDate: page.articleContent.publishDate,
              categories: Array.isArray(page.articleContent.categories) ? page.articleContent.categories : [],
              tags: Array.isArray(page.articleContent.tags) ? page.articleContent.tags : [],
            }
          : undefined,
        // Include blocks for landing pages or as fallback
        blocks: safeSections.map((section) => {
          const pageMappings = customMappings?.[page.slug];
          const sectionMapping = pageMappings?.[section.id];
          const block = sectionToACFBlock(section, sectionMapping);

          return {
            blockName: block.blockName,
            order: section.order,
            originalType: section.type,
            acfData: block.attrs.data as Record<string, unknown>,
          };
        }),
      };
    }),
  };
}

// Generování ACF Field Group JSON pro import do WP
export function generateACFFieldGroupJSON(
  blockName: string,
  fields: string[],
): object {
  return {
    key: `group_${blockName.replace(/[^a-z0-9]/g, "_")}`,
    title: blockName,
    fields: fields.map((field, index) => ({
      key: `field_${blockName.replace(/[^a-z0-9]/g, "_")}_${field}`,
      label: field.replace(/_/g, " ").replace(/\b\w/g, (l) => l.toUpperCase()),
      name: field,
      type: field.includes("image")
        ? "image"
        : field.includes("items")
          ? "repeater"
          : field.includes("content") || field.includes("html")
            ? "wysiwyg"
            : "text",
      instructions: "",
      required: 0,
      order: index,
    })),
    location: [
      [
        {
          param: "block",
          operator: "==",
          value: blockName,
        },
      ],
    ],
  };
}
