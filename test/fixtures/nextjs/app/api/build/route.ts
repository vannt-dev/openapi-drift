export async function POST() {
  return Response.json({ started: true }, { status: 202 });
}
