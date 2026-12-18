import { rankByEmbedding } from '@/lib/search/embedding-search';
import { apiError, apiJson, apiMethodNotAllowed } from '@/lib/api/response';
import { stopsWithPage } from '@/lib/server/request-abort-server';

export const runtime = 'nodejs';

async function handlePost(request: Request) {
  try {
    const body = (await request.json()) as {
      query?: string;
      items?: Array<{ id: string; text: string }>;
      embedModel?: string;
    };
    if (!body.query?.trim()) {
      return apiError('query is required.', 400);
    }
    const items = body.items ?? [];
    const ranked = await rankByEmbedding(
      items,
      body.query,
      item => item.text,
      body.embedModel,
      request.signal
    );
    return apiJson({
      query: body.query,
      results: ranked.map(entry => ({
        id: (entry.item as { id: string }).id,
        score: entry.score,
        method: entry.method,
      })),
    });
  } catch (error) {
    return apiError(error instanceof Error ? error.message : 'Embedding search failed.', 500);
  }
}

// The page that asked goes away: its Ollama call stops and the reply is an empty 499 (#142).
export const POST = stopsWithPage(handlePost);

export async function GET() {
  return apiMethodNotAllowed(['POST'], '/api/search/embeddings');
}
