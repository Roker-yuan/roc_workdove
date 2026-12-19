import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
export default function NotePreview({ body, change }: { body: string; change: (body: string) => void }) {
  const rows = body.split('\n');
  return (
    <Markdown
      remarkPlugins={[remarkGfm]}
      skipHtml
      components={{
        img: ({ alt }) => <span>{alt || '图片'}</span>,
        a: ({ children }) => <span className="blue">{children}</span>,
        li: ({ node, children }) => {
          const index = (node?.position?.start.line ?? 0) - 1;
          const match = rows[index]?.match(/^(\s*[-*+] )\[([ xX])\] /);
          return (
            <li className={match ? 'task-list-item' : undefined}>
              {match && (
                <input
                  aria-label="完成任务"
                  type="checkbox"
                  checked={match[2] !== ' '}
                  onChange={() => {
                    const lines = rows.slice();
                    lines[index] = lines[index].replace(/\[[ xX]\]/, match[2] === ' ' ? '[x]' : '[ ]');
                    change(lines.join('\n'));
                  }}
                />
              )}
              {children}
            </li>
          );
        },
        input: () => null,
      }}
    >
      {body}
    </Markdown>
  );
}
