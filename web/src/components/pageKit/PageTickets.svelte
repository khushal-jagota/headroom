<script lang="ts">
 import ManagerChildren from '../ManagerChildren.svelte';
 import type {ManagerPrincipal} from '../../lib/types';
 let {principal}: {principal:ManagerPrincipal}=$props();
</script>
<!-- "Tickets" is the card's own title, inside it (owner), as a checklist card names itself.
     Each Manager gets a fresh card: its own open groups, first page, loading state and motion. -->
<section class="page-tickets" aria-label="Tickets">{#key `${principal.kind}:${principal.id}`}<ManagerChildren title="Tickets" {principal}/>{/key}</section>
<style>
.page-tickets{margin-top:0}</style>
