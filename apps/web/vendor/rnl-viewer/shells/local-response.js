// A connection can fail after fetch has returned the headers. Apply the
// same transport error to the initial request and to both kinds of body.
export async function localIO(read, unavailable) {
  try {
    return await read();
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    throw new Error(unavailable(), { cause: error });
  }
}

export async function localJson(response, unavailable) {
  const text = await localIO(() => response.text(), unavailable);
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch (error) {
    if (response.ok) throw error;
    return null; // a non-JSON error still has an HTTP status
  }
}

export const localBytes = (response, unavailable) => localIO(() => response.arrayBuffer(), unavailable);
