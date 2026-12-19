import { useMemo } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { MailOpen } from 'lucide-react';
import type { ComposeMode, ConversationSummary, MessageDetail } from '@heximes/shared';
import { errorMessage } from '../lib/api';
import { useGo, useMailSearch } from '../lib/nav';
import { usePrefs } from '../lib/prefs';
import {
  folderById,
  searchFiltersFromParams,
  sessionQuery,
  useConversations,
  useFolders,
  useSearchConversations,
} from '../lib/queries';
import { ConversationList } from './ConversationList';
import { ReadingPane } from './ReadingPane';

export function MailPage() {
  const search = useMailSearch();
  const { bp } = usePrefs();
  const go = useGo();
  const qc = useQueryClient();
  const { data: session } = useQuery(sessionQuery);
  const selfEmail = session?.user.email ?? '';
  const { data: folders } = useFolders();

  const searchQuery = searchFiltersFromParams(search);
  const isSearch = searchQuery !== null;
  const folderId = search.folder || 'inbox';
  const folderName =
    folderById(folders, folderId)?.name ?? (folderId === 'inbox' ? 'Gelen Kutusu' : 'Posta');

  const convQuery = useConversations(folderId, !isSearch);
  const searchResults = useSearchConversations(searchQuery ?? {}, isSearch);
  const active = isSearch ? searchResults : convQuery;

  const items = useMemo(() => {
    const data = isSearch ? searchResults.data : convQuery.data;
    return data ? data.pages.flatMap((p) => p.items) : [];
  }, [isSearch, searchResults.data, convQuery.data]);

  const activeId = search.mesaj || null;

  const openConversation = (conv: ConversationSummary) => {
    go.toMail((prev) => ({ ...prev, mesaj: conv.id, m: undefined }));
  };

  const closeReading = () => {
    go.toMail((prev) => ({ ...prev, mesaj: undefined, m: undefined }));
  };

  const selectMessage = (id: string) => {
    go.toMail((prev) => ({ ...prev, m: id }));
  };

  const reply = (message: MessageDetail, mode: ComposeMode) => {
    go.toCompose({ mode, replyTo: message.id, from: folderId });
  };

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['folders'] });
    if (isSearch) void qc.invalidateQueries({ queryKey: ['search'] });
    else void qc.invalidateQueries({ queryKey: ['conversations', folderId] });
  };

  const clearSearch = () => {
    go.toMail({ folder: folderId });
  };

  const applyFilters = (patch: Partial<typeof search>) => {
    go.toMail((prev) => ({ ...prev, ...patch }));
  };

  // Gmail düzeni: liste tam genişlikte; bir konuşma açılınca listenin yerine okuma görünümü gelir.
  const showList = !activeId;
  const showReading = Boolean(activeId);
  const wide = bp !== 'mobile';

  return (
    <div className="workspace">
      {showList ? (
        <>
          <div className={`list-pane${wide ? ' list-wide' : ''}`}>
            <ConversationList
              mode={isSearch ? 'search' : 'folder'}
              folderId={folderId}
              folderName={folderName}
              search={search}
              items={items}
              isLoading={active.isPending}
              isError={active.isError}
              errorMessage={errorMessage(active.error)}
              onRetry={() => void active.refetch()}
              hasNextPage={Boolean(active.hasNextPage)}
              isFetchingNextPage={active.isFetchingNextPage}
              onLoadMore={() => void active.fetchNextPage()}
              activeId={activeId}
              selfEmail={selfEmail}
              onOpen={openConversation}
              onCloseActive={(ids) => {
                if (search.mesaj && ids.has(search.mesaj)) closeReading();
              }}
              onRefresh={refresh}
              onClearSearch={clearSearch}
              onApplyFilters={applyFilters}
              wide={wide}
            />
          </div>
        </>
      ) : null}

      {showReading ? (
        activeId ? (
          <ReadingPane
            key={activeId}
            convId={activeId}
            activeMessageId={search.m || null}
            onSelectMessage={selectMessage}
            onClose={closeReading}
            folderId={folderId}
            selfEmail={selfEmail}
            onReply={reply}
          />
        ) : (
          <section className="reading-pane" aria-label="İleti okuma">
            <div className="reading-empty">
              <span className="empty-icon" aria-hidden="true">
                <MailOpen size={22} />
              </span>
              <h3 style={{ margin: 0, fontSize: 16, color: 'var(--ink)' }}>Okumaya hazır mısınız?</h3>
              <p style={{ margin: 0, maxWidth: 320 }}>
                Soldaki listeden bir konuşma seçin; iletileri burada güvenle okuyabilirsiniz.
              </p>
            </div>
          </section>
        )
      ) : null}
    </div>
  );
}
