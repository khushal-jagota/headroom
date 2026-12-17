<script lang="ts">
 import ManagerChildren from '../ManagerChildren.svelte';
 import type {ManagerPrincipal} from '../../lib/types';
 let {principal}: {principal:ManagerPrincipal}=$props();
</script>
<section class="page-tickets" aria-label="Tickets">{#key `${principal.kind}:${principal.id}`}<ManagerChildren {principal}/>{/key}</section>
<style>
.page-tickets{margin-top:0}</style>
