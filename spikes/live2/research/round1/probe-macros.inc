static void probe_page(void)
{
    char path[128];
    snprintf(path, sizeof(path), "/tmp/probe-%d-%d", access("/tmp/edit", F_OK) == 0, total_pages + 1);
    FILE *fp = fopen(path, "w");
    for (int n = 0; n < 256; n++)
        fprintf(fp, "count%d %d\ndimen%d %d\n", n, COUNT_REG(n), n, SCALED_REG(n));
    for (int i = HASH_BASE; i <= eqtb_top; i++) {
        if (i == UNDEFINED_CONTROL_SEQUENCE) i = EQTB_SIZE + 1;
        if (i > eqtb_top) break;
        if (eqtb[i].b16.s1 < CALL || eqtb[i].b16.s1 > LONG_OUTER_CALL) continue;
        int name = hash[i].s1 - TOO_BIG_CHAR;
        if (name < 0) continue;
        for (int j = str_start[name]; j < str_start[name+1]; j++)
            fprintf(fp, "%04x", str_pool[j]);
        uint64_t digest = 0;
        for (int q = LLIST_link(eqtb[i].b32.s1); q != TEX_NULL; q = LLIST_link(q))
            digest = (digest ^ (uint32_t)LLIST_info(q)) * UINT64_C(1099511628211);
        fprintf(fp, " %llu\n", (unsigned long long)digest);
    }
    fclose(fp);
}
