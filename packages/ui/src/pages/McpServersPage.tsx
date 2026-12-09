import React, { useState, useCallback } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { toast } from 'react-toastify';
import {
  Box,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  CardDescription,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Textarea,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Badge,
  Separator,
  ScrollArea,
  Table,
  TableHeader,
  TableRow,
  TableCell,
  TableBody,
  AlertCircle,
  CheckCircle,
  Link as LinkIcon,
  ExternalLink,
  Loader2,
  Trash2,
  Edit,
  Plus,
} from '@/components/ui';
import { mcpApi } from '@/api/endpoints/mcp';
import type { McpServer, McpServerTransport } from '@/api/endpoints/mcp';
import { useMcpServers } from '@/hooks/useMcpServers';

const TRANSPORT_OPTIONS: { value: McpServerTransport; label: string; description: string }[] = [
  { value: 'stdio', label: 'STDIO', description: 'Local process communication (Claude Desktop, etc.)' },
  { value: 'sse', label: 'SSE', description: 'Server-Sent Events over HTTP' },
  { value: 'streamable-http', label: 'Streamable HTTP', description: 'Modern HTTP-based streaming transport' },
];

interface ServerCardProps {
  server: McpServer;
  onEdit: (server: McpServer) => void;
  onDelete: (id: string) => void;
  onConnect: (id: string) => void;
  onOAuthLogin: () => void;
  connectingId: string | null;
}

const ServerCard = React.memo(function ServerCard({
  server,
  onEdit,
  onDelete,
  onConnect,
  onOAuthLogin,
  connectingId,
}: ServerCardProps) {
  const isConnecting = connectingId === server.id;
  const transport = TRANSPORT_OPTIONS.find((t) => t.value === server.transport);
  const showOAuth = server.transport === 'sse' || server.transport === 'streamable-http';

  return (
    <Card className="w-full">
      <CardHeader className="pb-3">
        <div className="flex items-start justify-between gap-4">
          <div className="flex-1 min-w-0">
            <CardTitle className="truncate">{server.name}</CardTitle>
            <CardDescription className="truncate">{server.url || 'Local STDIO server'}</CardDescription>
          </div>
          <div className="flex items-center gap-2 flex-shrink-0">
            <Badge variant="outline" className="text-xs">
              {transport?.label || server.transport}
            </Badge>
            {server.status === 'connected' && (
              <Badge variant="default" className="text-xs gap-1">
                <CheckCircle className="h-3 w-3" />
                Connected
              </Badge>
            )}
            {server.status === 'error' && (
              <Badge variant="destructive" className="text-xs gap-1">
                <AlertCircle className="h-3 w-3" />
                Error
              </Badge>
            )}
          </div>
        </div>
      </CardHeader>
      <CardContent className="pt-0">
        <div className="flex flex-col sm:flex-row gap-3 items-start sm:items-center justify-between">
          <div className="flex flex-wrap gap-2">
            {showOAuth && (
              <Button
                variant="outline"
                size="sm"
                onClick={onOAuthLogin}
                disabled={isConnecting}
                className="gap-1"
              >
                <LinkIcon className="h-3.5 w-3.5" />
                Sign in with OAuth
              </Button>
            )}
            <Button
              variant={server.status === 'connected' ? 'secondary' : 'default'}
              size="sm"
              onClick={() => onConnect(server.id)}
              disabled={isConnecting || server.status === 'connected'}
            >
              {isConnecting ? (
                <>
                  <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
                  Connecting...
                </>
              ) : server.status === 'connected' ? (
                'Connected'
              ) : (
                'Connect'
              )}
            </Button>
            <Button variant="outline" size="sm" onClick={() => onEdit(server)}>
              <Edit className="h-3.5 w-3.5" />
            </Button>
            <Button variant="outline" size="sm" onClick={() => onDelete(server.id)}>
              <Trash2 className="h-3.5 w-3.5" />
            </Button>
          </div>
          {server.url && (
            <a
              href={server.url}
              target="_blank"
              rel="noopener noreferrer"
              className="text-xs text-muted-foreground hover:underline flex items-center gap-1"
            >
              <ExternalLink className="h-3 w-3" />
              Open URL
            </a>
          )}
        </div>
      </CardContent>
    </Card>
  );
});

ServerCard.displayName = 'ServerCard';

export function McpServersPage() {
  const navigate = useNavigate();
  const { workspaceId } = useParams<{ workspaceId: string }>();
  const {
    servers,
    isLoading,
    error,
    refetch,
    createServer,
    updateServer,
    deleteServer,
    connectServer,
  } = useMcpServers(workspaceId!);

  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const [editingServer, setEditingServer] = useState<McpServer | null>(null);
  const [connectingId, setConnectingId] = useState<string | null>(null);

  const [formData, setFormData] = useState({
    name: '',
    transport: 'stdio' as McpServerTransport,
    url: '',
    command: '',
    args: '',
    env: '',
    headers: '',
  });

  const handleOAuthLogin = useCallback(async (server: McpServer) => {
    try {
      const result = await mcpApi.oauthStart(server.id);
      if (!result.authorizationUrl) {
        toast.error('OAuth start did not return an authorization URL');
        return;
      }
      toast.success('Opening provider login…');
      window.open(result.authorizationUrl, '_blank', 'noopener,noreferrer');
    } catch (err) {
      toast.error(`OAuth start failed: ${err instanceof Error ? err.message : 'Unknown error'}`);
    }
  }, []);

  const resetForm = useCallback(() => {
    setFormData({
      name: '',
      transport: 'stdio',
      url: '',
      command: '',
      args: '',
      env: '',
      headers: '',
    });
    setEditingServer(null);
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      if (editingServer) {
        await updateServer(editingServer.id, formData);
        toast.success('Server updated');
      } else {
        await createServer(formData);
        toast.success('Server created — use "Sign in with OAuth" on the card if this is an SSE or Streamable HTTP server');
      }
      resetForm();
      setIsDialogOpen(false);
    } catch (err) {
      toast.error(`Failed to save server: ${err instanceof Error ? err.message : 'Unknown error'}`);
    }
  };

  const handleEdit = (server: McpServer) => {
    setEditingServer(server);
    setFormData({
      name: server.name,
      transport: server.transport,
      url: server.url || '',
      command: server.command || '',
      args: server.args?.join(' ') || '',
      env: JSON.stringify(server.env || {}, null, 2),
      headers: JSON.stringify(server.headers || {}, null, 2),
    });
    setIsDialogOpen(true);
  };

  const handleDelete = async (id: string) => {
    if (!confirm('Delete this MCP server?')) return;
    try {
      await deleteServer(id);
      toast.success('Server deleted');
    } catch (err) {
      toast.error(`Failed to delete: ${err instanceof Error ? err.message : 'Unknown error'}`);
    }
  };

  const handleConnect = async (id: string) => {
    setConnectingId(id);
    try {
      await connectServer(id);
      toast.success('Connected');
    } catch (err) {
      toast.error(`Connection failed: ${err instanceof Error ? err.message : 'Unknown error'}`);
    } finally {
      setConnectingId(null);
    }
  };

  const transport = TRANSPORT_OPTIONS.find((t) => t.value === formData.transport);

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-64">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="text-center py-12">
        <AlertCircle className="h-12 w-12 text-destructive mx-auto mb-4" />
        <p className="text-muted-foreground">Failed to load servers: {error}</p>
        <Button onClick={refetch} className="mt-4">
          Retry
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">MCP Servers</h1>
          <p className="text-muted-foreground">
            Manage Model Context Protocol servers for this workspace
          </p>
        </div>
        <Button onClick={() => { resetForm(); setIsDialogOpen(true); }}> <Plus className="mr-2 h-4 w-4" /> Add Server </Button>
      </div>

      <Card>
        <CardContent className="pt-6">
          {servers.length === 0 ? (
            <div className="text-center py-12">
              <Box asChild>
                <a href="#" onClick={(e) => { e.preventDefault(); resetForm(); setIsDialogOpen(true); }} className="text-primary hover:underline">
                  <Plus className="h-12 w-12 text-muted-foreground/50 mx-auto mb-4" />
                </a>
              </Box>
              <p className="text-muted-foreground mb-2">No MCP servers configured</p>
              <p className="text-sm text-muted-foreground/70">
                Click above or the button to add your first server
              </p>
            </div>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {servers.map((server) => (
                <ServerCard
                  key={server.id}
                  server={server}
                  onEdit={handleEdit}
                  onDelete={handleDelete}
                  onConnect={handleConnect}
                  onOAuthLogin={() => handleOAuthLogin(server)}
                  connectingId={connectingId}
                />
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Add / Edit MCP Server</CardTitle>
          <CardDescription>
            Configure a new MCP server or edit an existing one. For SSE and Streamable HTTP servers, use the "Sign in with OAuth" button on the server card after saving to authenticate.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSubmit} className="space-y-6">
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="name">Name *</Label>
                <Input
                  id="name"
                  value={formData.name}
                  onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                  placeholder="My MCP Server"
                  required
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="transport">Transport *</Label>
                <Select
                  value={formData.transport}
                  onValueChange={(value) => setFormData({ ...formData, transport: value as McpServerTransport })}
                >
                  <SelectTrigger id="transport">
                    <SelectValue placeholder="Select transport" />
                  </SelectTrigger>
                  <SelectContent>
                    {TRANSPORT_OPTIONS.map((opt) => (
                      <SelectItem key={opt.value} value={opt.value}>
                        <div className="flex flex-col">
                          <span className="font-medium">{opt.label}</span>
                          <span className="text-xs text-muted-foreground">{opt.description}</span>
                        </div>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            {transport?.value === 'sse' || transport?.value === 'streamable-http' ? (
              <div className="space-y-2">
                <Label htmlFor="url">Server URL *</Label>
                <Input
                  id="url"
                  type="url"
                  value={formData.url}
                  onChange={(e) => setFormData({ ...formData, url: e.target.value })}
                  placeholder="https://example.com/mcp"
                  required
                />
              </div>
            ) : (
              <div className="space-y-2">
                <Label htmlFor="command">Command *</Label>
                <Input
                  id="command"
                  value={formData.command}
                  onChange={(e) => setFormData({ ...formData, command: e.target.value })}
                  placeholder="npx -y @modelcontextprotocol/server-filesystem /path"
                  required
                />
              </div>
            )}

            {transport?.value === 'stdio' && (
              <div className="space-y-2">
                <Label htmlFor="args">Arguments (space-separated)</Label>
                <Input
                  id="args"
                  value={formData.args}
                  onChange={(e) => setFormData({ ...formData, args: e.target.value })}
                  placeholder="--arg1 --arg2=value"
                />
              </div>
            )}

            <div className="space-y-2">
              <Label htmlFor="env">Environment Variables (JSON)</Label>
              <Textarea
                id="env"
                value={formData.env}
                onChange={(e) => setFormData({ ...formData, env: e.target.value })}
                placeholder='{ "KEY": "value" }'
                rows={3}
                className="font-mono text-sm"
              />
            </div>

            {transport?.value === 'sse' || transport?.value === 'streamable-http' ? (
              <div className="space-y-2">
                <Label htmlFor="headers">Custom Headers (JSON)</Label>
                <Textarea
                  id="headers"
                  value={formData.headers}
                  onChange={(e) => setFormData({ ...formData, headers: e.target.value })}
                  placeholder='{ "Authorization": "Bearer token" }'
                  rows={3}
                  className="font-mono text-sm"
                />
              </div>
            ) : null}

            <div className="flex justify-end gap-3 pt-4 border-t">
              <Button type="button" variant="outline" onClick={() => { resetForm(); setIsDialogOpen(false); }}> Cancel </Button>
              <Button type="submit" disabled={isDialogOpen && !formData.name}> {editingServer ? 'Update' : 'Create'} Server </Button>
            </div>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
