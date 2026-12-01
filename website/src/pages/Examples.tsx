import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Badge } from '@/components/ui/badge'
import { CheckCircle2 } from 'lucide-react'

export function Examples() {
  return (
    <div className="container py-8">
      <div className="mx-auto max-w-[1200px]">
        <div className="mb-8">
          <h1 className="text-4xl font-bold mb-4">Examples</h1>
          <p className="text-lg text-muted-foreground">
            Use cases for SyncKit. The snippets assume a JSON REST API under <code className="font-mono">/api</code>.
          </p>
        </div>

        <Tabs defaultValue="todo-app" className="w-full">
          <TabsList className="grid w-full grid-cols-4">
            <TabsTrigger value="todo-app">Todo App</TabsTrigger>
            <TabsTrigger value="chat-app">Chat App</TabsTrigger>
            <TabsTrigger value="ecommerce">E-Commerce</TabsTrigger>
            <TabsTrigger value="forms">Forms</TabsTrigger>
          </TabsList>

          <TabsContent value="todo-app" className="space-y-6 mt-6">
            <TodoAppExample />
          </TabsContent>

          <TabsContent value="chat-app" className="space-y-6 mt-6">
            <ChatAppExample />
          </TabsContent>

          <TabsContent value="ecommerce" className="space-y-6 mt-6">
            <ECommerceExample />
          </TabsContent>

          <TabsContent value="forms" className="space-y-6 mt-6">
            <FormsExample />
          </TabsContent>
        </Tabs>
      </div>
    </div>
  )
}

function FeatureList({ items }: { items: string[] }) {
  return (
    <div>
      <h4 className="font-semibold mb-2">Features</h4>
      <ul className="space-y-2 text-sm text-muted-foreground">
        {items.map((item) => (
          <li key={item} className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 text-green-600" />
            {item}
          </li>
        ))}
      </ul>
    </div>
  )
}

function CodeSection({ title, code }: { title: string; code: string }) {
  return (
    <div>
      <h4 className="font-semibold mb-2">{title}</h4>
      <div className="terminal-window">
        <div className="p-4">
          <pre className="text-sm overflow-x-auto">
            <code>{code}</code>
          </pre>
        </div>
      </div>
    </div>
  )
}

function TodoAppExample() {
  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <div className="flex items-start justify-between">
            <div>
              <CardTitle className="flex items-center gap-2">
                <CheckCircle2 className="h-5 w-5 text-emerald-400" />
                Offline-First Todo Application
              </CardTitle>
              <CardDescription>
                A todo app that keeps working offline and syncs its changes when the connection returns
              </CardDescription>
            </div>
            <div className="flex gap-2">
              <Badge>React</Badge>
              <Badge variant="outline">TypeScript</Badge>
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <FeatureList
            items={[
              'Create, update, and delete todos offline',
              'Queued changes are sent automatically when the connection is restored',
              'Pending/failed counters from useSyncStatus, network state from useOnline',
              'HTTP 409 conflicts resolved with the last-write-wins strategy',
              'Failed requests retried with exponential backoff'
            ]}
          />

          <CodeSection
            title="Setup"
            code={`import type { SyncKitConfig } from '@oxog/synckit'
import { SyncKitProvider } from '@oxog/synckit/react'

const config: SyncKitConfig = {
  name: 'todo-app',
  storage: 'indexeddb',
  executor: async (operation) => {
    const response = await fetch(\`/api/\${operation.resource}\`, {
      method: operation.method,
      headers: { 'Content-Type': 'application/json' },
      body: operation.method === 'DELETE' ? undefined : JSON.stringify(operation.payload)
    })
    if (!response.ok) {
      // status drives retry/conflict handling; data carries the server version on 409
      throw Object.assign(new Error(\`HTTP \${response.status}\`), {
        status: response.status,
        data: await response.json().catch(() => undefined)
      })
    }
    return response.status === 204 ? null : response.json()
  },
  retry: { maxAttempts: 5, baseDelay: 2000, backoff: 'exponential' },
  conflictStrategy: 'last-write-wins'
}

export function App() {
  return (
    <SyncKitProvider config={config} fallback={<p>Loading...</p>}>
      <TodoApp />
    </SyncKitProvider>
  )
}`}
          />

          <CodeSection
            title="Component Implementation"
            code={`import { useState } from 'react'
import { useSync, useSyncStatus, useOnline } from '@oxog/synckit/react'

interface Todo {
  id: string
  title: string
  completed: boolean
}

export function TodoApp() {
  const [todos, setTodos] = useState<Todo[]>([])
  const { push } = useSync()
  const { pending, failed } = useSyncStatus()
  const isOnline = useOnline()

  const addTodo = (title: string) => {
    const todo: Todo = { id: crypto.randomUUID(), title, completed: false }
    setTodos((prev) => [...prev, todo])
    push({ resource: 'todos', method: 'POST', payload: todo })
  }

  const toggleTodo = (todo: Todo) => {
    const updated = { ...todo, completed: !todo.completed }
    setTodos((prev) => prev.map((t) => (t.id === todo.id ? updated : t)))
    push({ resource: \`todos/\${todo.id}\`, method: 'PUT', payload: updated })
  }

  const deleteTodo = (id: string) => {
    setTodos((prev) => prev.filter((t) => t.id !== id))
    push({ resource: \`todos/\${id}\`, method: 'DELETE', payload: null })
  }

  return (
    <div>
      <header>
        <h1>Todos</h1>
        <span>{isOnline ? 'Online' : 'Offline'}</span>
        {pending > 0 && <span>{pending} pending</span>}
        {failed > 0 && <span>{failed} failed</span>}
      </header>

      <button onClick={() => addTodo('New todo')}>Add</button>

      <ul>
        {todos.map((todo) => (
          <li key={todo.id}>
            <input type="checkbox" checked={todo.completed} onChange={() => toggleTodo(todo)} />
            {todo.title}
            <button onClick={() => deleteTodo(todo.id)}>Delete</button>
          </li>
        ))}
      </ul>
    </div>
  )
}`}
          />
        </CardContent>
      </Card>
    </div>
  )
}

function ChatAppExample() {
  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <div className="flex items-start justify-between">
            <div>
              <CardTitle>Offline-Capable Chat Application</CardTitle>
              <CardDescription>
                Messages are queued while offline and sent later, also from a service worker
              </CardDescription>
            </div>
            <div className="flex gap-2">
              <Badge>Vue</Badge>
              <Badge variant="outline">TypeScript</Badge>
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <FeatureList
            items={[
              'Send messages while offline',
              'Background Sync through a service worker (Chromium-based browsers) after the page is closed',
              'Messages shown immediately and marked as sent in onSuccess',
              'The message id doubles as idempotency key: pushing it twice queues it once',
              'Automatic retry with exponential backoff'
            ]}
          />

          <CodeSection
            title="Setup with Background Sync"
            code={`import { createApp } from 'vue'
import { createSyncKit } from '@oxog/synckit/vue'
import { backgroundSyncPlugin } from '@oxog/synckit/plugins'
import { registerServiceWorker } from '@oxog/synckit/sw'
import App from './App.vue'

// sw.js uses setupSWHandlers + createDefaultSyncHandler({ dbName: 'synckit-chat-app' })
const registration = await registerServiceWorker({ swPath: '/sw.js' })

const app = createApp(App)

app.use(createSyncKit({
  name: 'chat-app',
  storage: 'indexeddb',
  executor: async (operation) => {
    const response = await fetch('/api/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(operation.payload)
    })
    if (!response.ok) throw Object.assign(new Error(\`HTTP \${response.status}\`), { status: response.status })
    return response.json()
  },
  plugins: registration ? [backgroundSyncPlugin({ swRegistration: registration })] : []
}))

app.mount('#app')`}
          />

          <CodeSection
            title="Component Implementation"
            code={`<script setup lang="ts">
import { ref } from 'vue'
import { useSync, useSyncStatus, useOnline } from '@oxog/synckit/vue'

interface Message {
  id: string
  text: string
  sentAt: number
  status: 'queued' | 'sent'
}

const { push } = useSync()
const { pending } = useSyncStatus()
const { isOnline } = useOnline()

const messages = ref<Message[]>([])
const newMessage = ref('')

const sendMessage = () => {
  const message: Message = { id: crypto.randomUUID(), text: newMessage.value, sentAt: Date.now(), status: 'queued' }
  messages.value.push(message)

  push({
    id: message.id,
    resource: 'messages',
    method: 'POST',
    payload: { id: message.id, text: message.text, sentAt: message.sentAt },
    onSuccess: () => {
      const sent = messages.value.find((m) => m.id === message.id)
      if (sent) sent.status = 'sent'
    }
  })

  newMessage.value = ''
}
</script>

<template>
  <div class="chat-app">
    <header>
      <h1>Chat</h1>
      <span v-if="!isOnline">Offline mode</span>
      <span v-if="pending > 0">{{ pending }} messages queued</span>
    </header>

    <div v-for="msg in messages" :key="msg.id" class="message">
      <p>{{ msg.text }}</p>
      <span class="status">{{ msg.status }}</span>
    </div>

    <form @submit.prevent="sendMessage">
      <input v-model="newMessage" placeholder="Type a message..." />
      <button type="submit">Send</button>
    </form>
  </div>
</template>`}
          />
        </CardContent>
      </Card>
    </div>
  )
}

function ECommerceExample() {
  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <div className="flex items-start justify-between">
            <div>
              <CardTitle>E-Commerce Shopping Cart</CardTitle>
              <CardDescription>
                Offline shopping cart with encrypted storage and batched requests
              </CardDescription>
            </div>
            <div className="flex gap-2">
              <Badge>Svelte</Badge>
              <Badge variant="outline">TypeScript</Badge>
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <FeatureList
            items={[
              'Add/remove items offline',
              'Queued payloads encrypted at rest in IndexedDB (AES-GCM)',
              'Operations sent in batches (per resource, up to 5 per request)',
              'Queue and network status from Svelte stores'
            ]}
          />

          <CodeSection
            title="Setup with Encryption & Batching"
            code={`// stores.ts
import { createSyncStore } from '@oxog/synckit/svelte'
import { encryptionPlugin, batchingPlugin } from '@oxog/synckit/plugins'

export const sync = createSyncStore({
  name: 'shop-cart',
  storage: 'indexeddb',
  executor: async (operation) => {
    const response = await fetch(\`/api/\${operation.resource}\`, {
      method: operation.method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(operation.payload)
    })
    if (!response.ok) throw Object.assign(new Error(\`HTTP \${response.status}\`), { status: response.status })
    return response.json()
  },
  plugins: [
    // Only the stored copy is encrypted; the executor receives plain payloads
    encryptionPlugin({ key: userPassphrase, salt: 'shop-cart' }),
    batchingPlugin({
      maxBatchSize: 5,
      batchWindow: 1000,
      // One result per operation, same order; an Error marks that operation failed
      batchExecutor: async (operations) => {
        const response = await fetch('/api/cart/batch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(operations.map(({ id, resource, payload }) => ({ id, resource, payload })))
        })
        if (!response.ok) return operations.map(() => new Error(\`HTTP \${response.status}\`))
        return response.json()
      }
    })
  ]
})`}
          />

          <CodeSection
            title="Component Implementation"
            code={`<script lang="ts">
  import { sync } from './stores'
  import { createQueueStore, createOnlineStore } from '@oxog/synckit/svelte'

  interface Product {
    id: string
    name: string
    price: number
  }

  const queue = createQueueStore(sync.kernel)
  const online = createOnlineStore(sync.kernel)

  let cart: Product[] = []

  function addToCart(product: Product) {
    cart = [...cart, product]
    sync.push({ resource: 'cart/add', method: 'POST', payload: { productId: product.id, quantity: 1 } })
  }

  function removeFromCart(productId: string) {
    cart = cart.filter((item) => item.id !== productId)
    sync.push({ resource: 'cart/remove', method: 'POST', payload: { productId } })
  }

  function checkout() {
    sync.push({ resource: 'cart/checkout', method: 'POST', payload: { items: cart.map((item) => item.id) } })
  }
</script>

<div class="cart">
  <header>
    <h2>Shopping Cart ({cart.length})</h2>
    {#if !$online.isOnline}
      <span class="offline">Offline</span>
    {/if}
    {#if $queue.pending.length > 0}
      <span>{$queue.pending.length} operations pending</span>
    {/if}
  </header>

  <ul>
    {#each cart as item}
      <li>
        <span>{item.name} - \${item.price}</span>
        <button on:click={() => removeFromCart(item.id)}>Remove</button>
      </li>
    {/each}
  </ul>

  <button class="checkout" disabled={cart.length === 0} on:click={checkout}>
    Checkout
  </button>
</div>`}
          />
        </CardContent>
      </Card>
    </div>
  )
}

function FormsExample() {
  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <div className="flex items-start justify-between">
            <div>
              <CardTitle>Offline Form Submission</CardTitle>
              <CardDescription>
                Form with draft auto-save and submissions that survive going offline
              </CardDescription>
            </div>
            <div className="flex gap-2">
              <Badge>Vanilla JS</Badge>
              <Badge variant="outline">TypeScript</Badge>
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <FeatureList
            items={[
              'Draft auto-saved to localStorage as the user types',
              'Submissions queued in IndexedDB and sent when online',
              'Submission status from onSuccess / onError',
              'Automatic retry on network errors and 5xx responses'
            ]}
          />

          <CodeSection
            title="Setup"
            code={`import { createSyncKit } from '@oxog/synckit'
import { analyticsPlugin } from '@oxog/synckit/plugins'

const sync = createSyncKit({
  name: 'contact-form',
  storage: 'indexeddb',
  executor: async (operation) => {
    const response = await fetch('/api/contact', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(operation.payload)
    })
    if (!response.ok) throw Object.assign(new Error(\`HTTP \${response.status}\`), { status: response.status })
    return response.json()
  },
  retry: { maxAttempts: 5 },
  plugins: [
    analyticsPlugin({
      onEvent: (event) => console.log('Form event:', event.type)
    })
  ]
})

await sync.init()`}
          />

          <CodeSection
            title="Implementation"
            code={`const form = document.querySelector('form')!
const statusEl = document.querySelector<HTMLElement>('.status')!

let autoSaveTimer: ReturnType<typeof setTimeout> | undefined

// Auto-save the draft on input
form.addEventListener('input', () => {
  clearTimeout(autoSaveTimer)
  autoSaveTimer = setTimeout(() => {
    const data = Object.fromEntries(new FormData(form))
    localStorage.setItem('form-draft', JSON.stringify(data))
    statusEl.textContent = 'Draft saved'
  }, 500)
})

// Queue the submission
form.addEventListener('submit', (e) => {
  e.preventDefault()
  const data = Object.fromEntries(new FormData(form))

  sync.push({
    resource: 'contact',
    method: 'POST',
    payload: data,
    priority: 'high',
    onSuccess: () => {
      statusEl.textContent = 'Submitted successfully'
    },
    onError: (error) => {
      statusEl.textContent = \`Attempt failed: \${error.message}\`
    }
  })

  statusEl.textContent = sync.isOnline() ? 'Submitting...' : 'Offline: will submit when back online'
  form.reset()
  localStorage.removeItem('form-draft')
})

// Restore the draft on load
const draft = localStorage.getItem('form-draft')
if (draft) {
  for (const [key, value] of Object.entries(JSON.parse(draft) as Record<string, string>)) {
    const input = form.querySelector<HTMLInputElement | HTMLTextAreaElement>(\`[name="\${key}"]\`)
    if (input) input.value = value
  }
  statusEl.textContent = 'Draft restored'
}`}
          />
        </CardContent>
      </Card>
    </div>
  )
}
