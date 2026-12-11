    uint64_t pool_hash = 0;
    for (int i=0;i<pool_ptr;i++) pool_hash=(pool_hash ^ str_pool[i])*UINT64_C(1099511628211);
    fprintf(fp,"pool %llu\nstr_ptr %d\n", (unsigned long long)pool_hash,str_ptr);
    fprintf(fp,"offset %d\nlast_bop %d\ndvi_h %d\ndvi_v %d\n",dvi_offset,last_bop,dvi_h,dvi_v);
    fprintf(fp,"dyn_used %d\nvar_used %d\n",dyn_used,var_used);
    fprintf(fp,"maxh %d\nmaxv %d\n",max_h,max_v);
    fprintf(fp,"save_ptr %d\ninput_depth %d\n", save_ptr,input_ptr);
    for(int i=0;i<8;i++) fprintf(fp,"page_so_far%d %d\n",i,page_so_far[i]);
