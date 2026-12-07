<script setup lang="ts">
definePageMeta({ layout: 'server', middleware: ['auth'] })
</script>

<template>
  <ChatConversationView />
</template>
