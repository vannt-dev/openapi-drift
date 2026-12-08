import { NextResponse, type NextRequest } from 'next/server';

type Params = { params: Promise<{ id: string }> };

export const GET = async (_req: NextRequest, { params }: Params) => {
  const { id } = await params;
  return NextResponse.json({ id });
};

async function remove() {
  return new Response(null, { status: 204 });
}

export { remove as DELETE };
