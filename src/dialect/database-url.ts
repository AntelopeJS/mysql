/** How a client library writes a name in the path of its URL, and reads it back. */
interface PathCoding {
  readonly encode: (name: string) => string;
  readonly decode: (path: string) => string;
}

/**
 * Puts a database in the path of a connection URL, where a client library reads its name. A URL
 * resolves the `.` and `..` of its path, and a library may leave a character encoded, so a name
 * that reads back as another one is refused.
 */
export function NameDatabase(
  url: URL,
  database: string,
  { encode, decode }: PathCoding,
): void {
  url.pathname = `/${encode(database)}`;
  if (decode(url.pathname.slice(1)) !== database) {
    throw new Error(
      `'${database}' cannot be the database of a connection URL, which would name another one`,
    );
  }
}
