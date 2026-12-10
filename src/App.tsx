import LivePreview from "./components/LivePreview";
import FilePreviewPane from "./components/FilePreviewPane";
import EmptyState from "./components/EmptyState";
import ChatHeader from "./components/ChatHeader";
import ChatInput from "./components/ChatInput";
import AppSidebar from "./components/layout/AppSidebar";
import GlobalHeader from "./components/layout/GlobalHeader";
import AppShell from "./components/layout/AppShell";
import AmbientBackground from "./components/sonne-core/AmbientBackground";
import Dashboard from "./features/dashboard/Dashboard";
import ChatMessageItem from "./components/ChatMessage";
import "./App.css";
import "./styles/tokens.css";
import "./styles/sonne-v2.css";
import { useWorkspacePreferences } from "./hooks/useWorkspacePreferences";
import { useMessagePresentation } from "./hooks/useMessagePresentation";
import { useModelSettings } from "./features/models/useModelSettings";
import { useConversation } from "./features/chat/useConversation";
import { useSendMessage } from "./features/chat/useSendMessage";

export function App() {
  const { activeWorkspace, setActiveWorkspace, sidebarCollapsed, setSidebarCollapsed,
    importNotice, setImportNotice, chatSearch, setChatSearch } = useWorkspacePreferences();
  const { highlightCode, handleCopy } = useMessagePresentation();
  const settings = useModelSettings();
  const { models, modelsLoaded, selectedModel, setSelectedModel, modeSetting, setModeSetting,
    allowThinking, setAllowThinking } = settings;
  const chat = useConversation(() => setActiveWorkspace("assistant"));
  const { chatId, chatSummaries, openConversation, retryRestore, chatRestoreError, isSwitchingChat,
    messages, input, setInput, attachments, receiveAttachments, archiveContextFiles, addArchiveItem,
    selectedAttachmentId, setSelectedAttachmentId, previewHtml, setPreviewHtml, handleOpenPreview,
    isGenerating, handleStopGeneration, handleEdit, modelActivity, elapsedSec, bottomRef, sendError } = chat;
  const handleSend = useSendMessage(chat, settings);
  const localAiReady = modelsLoaded && models.length > 0;
  const currentChatTitle = chatSummaries.find((chat) => chat.id === chatId)?.title || "Новий чат";
  const ambientState = sendError ? "error" : isGenerating ? "generating" : "idle";

  return (
    <AppShell
      sidebarCollapsed={sidebarCollapsed}
      isGenerating={isGenerating}
      ambient={<AmbientBackground variant={activeWorkspace} state={ambientState} />}
      sidebar={(
        <AppSidebar
          chats={chatSummaries}
          activeChatId={chatId}
          activeWorkspace={activeWorkspace}
          collapsed={sidebarCollapsed}
          searchQuery={chatSearch}
          localAiReady={localAiReady}
          modelsLoaded={modelsLoaded}
          onToggleCollapsed={() => setSidebarCollapsed((value) => !value)}
          onWorkspaceChange={setActiveWorkspace}
          onNewChat={() => void openConversation()}
          onSelectChat={(nextChatId) => void openConversation(nextChatId)}
        />
      )}
      header={(
        <GlobalHeader
          workspaceLabel={activeWorkspace === "dashboard" ? "Dashboard" : "Assistant"}
          searchQuery={chatSearch}
          onSearchChange={setChatSearch}
          localAiReady={localAiReady}
          modelsLoaded={modelsLoaded}
          modelsCount={models.length}
          onStop={isGenerating && activeWorkspace === "dashboard" ? handleStopGeneration : undefined}
        />
      )}
    >
      {importNotice && (
        <div className="chat-error" role="alert">
          Імпорт вкладень завершився з помилкою. Перевірте файли у вихідній розмові.
          <button type="button" onClick={() => setImportNotice(false)}>Закрити</button>
        </div>
      )}
      {chatRestoreError && (
        <div className="chat-error" role="alert">
          Не вдалося відкрити розмову: {chatRestoreError}
          <button type="button" onClick={retryRestore}>Повторити</button>
        </div>
      )}
      {activeWorkspace === "dashboard" ? (
        <div className="sonne-workspace-stage">
          <Dashboard
            chats={chatSummaries}
            models={models}
            modelsLoaded={modelsLoaded}
            sphereState={isGenerating ? (modelActivity?.thinking ? "thinking" : "generating") : "idle"}
            onOpenAssistant={() => setActiveWorkspace("assistant")}
            onNewChat={() => void openConversation()}
            onOpenChat={(nextChatId) => void openConversation(nextChatId)}
          />
        </div>
      ) : (
        <div className="sonne-workspace-stage">
          <section className="sonne-assistant-workspace">
            <div className="sonne-assistant-toolbar">
              <span className="sonne-assistant-toolbar__title" title={currentChatTitle}>
                {currentChatTitle}
              </span>
              <ChatHeader
                models={models}
                selectedModel={selectedModel}
                onSelectedModelChange={setSelectedModel}
                modeSetting={modeSetting}
                onModeSettingChange={setModeSetting}
                allowThinking={allowThinking}
                onToggleThinking={() => setAllowThinking((value) => !value)}
                messagesLength={messages.length}
                onNewChat={() => void openConversation()}
                isGenerating={isGenerating}
                modelActivity={modelActivity}
                elapsedSec={elapsedSec}
              />
            </div>

            <div className="sonne-assistant-body">
              <div className="sonne-assistant-main">
                <div className="chat-pane">
                  <main className="sonne-messages">
                    {isSwitchingChat ? (
                      <div className="sonne-chat-loading" role="status">Відкриваю розмову…</div>
                    ) : messages.length === 0 ? (
                      <EmptyState />
                    ) : (
                      messages.map((message, index) => (
                        <ChatMessageItem
                          key={message.dbId ?? `${message.role}-${index}`}
                          message={message}
                          index={index}
                          totalMessages={messages.length}
                          isGenerating={isGenerating}
                          onPreview={handleOpenPreview}
                          highlightCode={highlightCode}
                          onCopy={handleCopy}
                          onEdit={handleEdit}
                        />
                      ))
                    )}
                    <div ref={bottomRef} />
                  </main>

                  {sendError && (
                    <div className="chat-error" role="alert">
                      Не вдалося зберегти або розпочати повідомлення: {sendError}
                    </div>
                  )}

                  {chatId && !isSwitchingChat && (
                    <ChatInput key={chatId}
                      input={input}
                      onInputChange={setInput}
                      attachments={attachments}
                      onAttachmentsChange={receiveAttachments}
                      isGenerating={isGenerating}
                      elapsedSec={elapsedSec}
                      onSend={handleSend}
                      onStop={handleStopGeneration}
                      chatId={chatId}
                      hasArchiveContext={archiveContextFiles.length > 0}
                      onPreviewAttachment={(attachment) => {
                        setSelectedAttachmentId(attachment.id);
                        setPreviewHtml(null);
                      }}
                      onArchiveContent={addArchiveItem}
                    />
                  )}
                </div>
              </div>

              {selectedAttachmentId && attachments.find((item) => item.id === selectedAttachmentId) && (
                <FilePreviewPane key={selectedAttachmentId}
                  attachment={attachments.find((item) => item.id === selectedAttachmentId)!}
                  onClose={() => setSelectedAttachmentId(null)}
                />
              )}
              {previewHtml !== null && (
                <LivePreview html={previewHtml} onClose={() => setPreviewHtml(null)} />
              )}
            </div>
          </section>
        </div>
      )}
    </AppShell>
  );
}

export default App;
